import { html, css, PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { lucarneStyles } from '../shared/design-tokens.js';
import { LucarneCardBase, LucarneConfigError } from '../shared/card-base.js';
import type { HomeAssistant, MemberSummary, RenderableTask, RewardClaim, RewardsState } from '../shared/types.js';
import { subscribeFamilyState, SYNTHETIC_HOUSEHOLD } from '../shared/family-subscription.js';
import type { FamilyState } from '../shared/family-subscription.js';
import { RewardsOverlay } from '../shared/rewards-optimistic.js';
import { affordableRewards } from '../shared/rewards-math.js';
import { parseRRule, isRoutineDueToday } from '../shared/recurrence.js';
import {
  currentScrollBucket,
  isCompletionStale,
  msUntilNextDailyBoundary,
} from '../shared/date-helpers.js';

import '../components/member-column.js';
import '../components/add-task-popover.js';
import '../components/edit-task-popover.js';
import '../components/rewards-modal.js';
import { markBoot } from '../shared/boot-marks.js';

export interface LucarneChoresCardConfig {
  type: 'custom:lucarne-chores-card';
  title?: string;
  members: string[];
  /** Members hidden from the card; they keep their slot in `members` ordering. */
  hidden_members?: string[];
  show_routines?: boolean;
  show_tasks?: boolean;
  show_streak?: boolean;
  /** Balance pill and rewards modal on each member column. Default true. */
  show_rewards?: boolean;
  hide_names?: boolean;
  /** At Auto height, fill the viewport like the Today and Calendar cards. Default false. */
  fill_viewport?: boolean;
  /** Auto-scroll each column to the current time-of-day section. Default true. */
  auto_scroll?: boolean;
  /** Local HH:MM at/after which columns scroll to the Afternoon section. Default '12:00'. */
  afternoon_start?: string;
  /** Local HH:MM at/after which columns scroll to the Night section. Default '19:00'. */
  night_start?: string;
  /** When true, forward card errors to a Home Assistant persistent_notification. */
  debug?: boolean;
}

/** Defaults for the auto-scroll thresholds, shared by the card and its editor. */
export const DEFAULT_AFTERNOON_START = '12:00';
export const DEFAULT_NIGHT_START = '19:00';

/**
 * How long an optimistic add lingers before self-clearing if the family-state
 * subscription never delivers the real task (the subscription is slow/unreliable
 * on some clients — e.g. iPad Safari). Bounds a missed reconcile so a phantom
 * row can't stay forever; the task is on the server regardless and reappears on
 * the next refresh/remount.
 */
const OPTIMISTIC_ADD_TTL_MS = 10_000;

/**
 * How long an optimistic edit lingers before self-clearing if no push ever
 * confirms it. Sized above the family-state fallback poll interval (~20s) so the
 * override survives until at least one refresh carries the saved values; the
 * edit is on the server regardless and wins on the next refresh/remount.
 */
const OPTIMISTIC_EDIT_TTL_MS = 30_000;

/**
 * Whether a pushed task reflects an optimistic edit's saved values, across every
 * field the edit popover can change. Used to retire an edit override once the
 * server catches up.
 *
 * Comparison is by string equality. If the backend echoes `due` or `recurrence`
 * in a normalized form that differs from what the popover sent (e.g. a date-only
 * `due` round-tripped as `…T00:00:00`, or an equivalent RRULE reserialized), the
 * match can miss even though the values are semantically equal — the override
 * then lingers until its TTL backstop (`OPTIMISTIC_EDIT_TTL_MS`) clears it. That
 * is harmless: the override only ever shows what the user just saved.
 */
function editMatches(real: RenderableTask, opt: RenderableTask): boolean {
  if (real.summary !== opt.summary) return false;
  if ((real.due ?? '') !== (opt.due ?? '')) return false;
  const a = real.metadata;
  const b = opt.metadata;
  return (
    a.type === b.type &&
    a.icon === b.icon &&
    a.recurrence === b.recurrence &&
    (a.time_of_day ?? 'anytime') === (b.time_of_day ?? 'anytime') &&
    (a.assignee_slug ?? '') === (b.assignee_slug ?? '') &&
    (a.current_owner ?? '') === (b.current_owner ?? '') &&
    (a.points ?? 0) === (b.points ?? 0) &&
    JSON.stringify(a.rotation_owners ?? []) === JSON.stringify(b.rotation_owners ?? [])
  );
}

(window as Window & typeof globalThis & { customCards?: object[] }).customCards =
  (window as Window & typeof globalThis & { customCards?: object[] }).customCards || [];
(window as Window & typeof globalThis & { customCards?: object[] }).customCards!.push({
  type: 'lucarne-chores-card',
  name: 'Lucarne Chores',
  description: 'Family chore grid with streaks and celebration',
  preview: true,
});
// Breadcrumb, not a registration: @customElement below has not run yet. The
// three cards are spread across the module graph, so the last mark present in
// window.__lucarneBoot.marks locates where evaluation stopped (issue #101).
markBoot('evaluating:lucarne-chores-card');

@customElement('lucarne-chores-card')
export class LucarneChoresCard extends LucarneCardBase<LucarneChoresCardConfig> {
  static styles = [
    lucarneStyles,
    css`
      :host {
        display: block;
        height: 100%;
        font-family: var(--primary-font-family, sans-serif);
      }
      /* Fill HA's grid cell: a fixed row count gives it a height, and at Auto
         height 100% resolves to auto, so the card sizes to its content — the
         same rule HA's own cards use (issue #156). */
      ha-card {
        height: 100%;
        padding: 0;
        overflow: hidden;
        display: flex;
        flex-direction: column;
      }
      /* fill_viewport: the same kiosk height as the Today and Calendar cards.
         max-height lets a fixed row count win; at Auto height it resolves to none. */
      :host([fill-viewport]) ha-card {
        height: var(--lucarne-card-fill-height);
        max-height: 100%;
      }
      .card-header {
        display: flex;
        align-items: center;
        padding: var(--lucarne-spacing-lg) var(--lucarne-spacing-xl) var(--lucarne-spacing-md);
        border-bottom: 1px solid rgba(0, 0, 0, 0.07);
      }
      .card-title {
        font-size: var(--lucarne-fs-lg);
        font-weight: 700;
        color: var(--lucarne-on-surface);
        margin: 0;
      }
      .members-grid {
        display: flex;
        flex-direction: row;
        flex-wrap: nowrap;
        /* Shrink into a fixed-height cell and scroll there, rather than being
           clipped by ha-card. */
        flex: 1 1 auto;
        min-height: 0;
        overflow-x: auto;
        overflow-y: auto;
        -webkit-overflow-scrolling: touch;
        scroll-snap-type: x proximity;
      }
      .member-cell {
        display: flex;
        flex: 1 0 220px;
        min-width: 220px;
        border-right: 1px solid rgba(0, 0, 0, 0.07);
        position: relative;
        scroll-snap-align: start;
      }
      .member-cell:last-child {
        border-right: none;
      }
      /* Stretch the column to the cell so equal-height columns pin their
         streaks to the same baseline (see member-column .lists/.streak-area). */
      .member-cell lucarne-member-column {
        flex: 1 1 auto;
        min-width: 0;
      }
      @media (max-width: 600px) {
        .members-grid {
          flex-direction: column;
          scroll-snap-type: none;
        }
        .member-cell {
          flex: 1 1 auto;
          min-width: 0;
          width: 100%;
          border-right: none;
          border-bottom: 1px solid rgba(0, 0, 0, 0.07);
        }
        .member-cell:last-child {
          border-bottom: none;
        }
      }
      .error-block {
        padding: var(--lucarne-spacing-xl);
        color: var(--lucarne-on-surface-muted);
        font-size: var(--lucarne-fs-sm);
        text-align: center;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: var(--lucarne-spacing-sm);
      }
      .error-block strong {
        color: var(--lucarne-on-surface);
        font-size: var(--lucarne-fs-md);
      }
      .loading {
        padding: var(--lucarne-spacing-xl);
        color: var(--lucarne-on-surface-muted);
        font-size: var(--lucarne-fs-sm);
        text-align: center;
      }
    `,
  ];

  @property({ attribute: false }) hass!: HomeAssistant;

  @state() private _config?: LucarneChoresCardConfig;
  @state() private _familyState: FamilyState | null = null;
  @state() private _addTaskMember: MemberSummary | null = null;
  @state() private _editTask: RenderableTask | null = null;
  @state() private _rewardsMember: MemberSummary | null = null;
  /**
   * Optimistic toggle overrides keyed by task uid. A tap flips the row here
   * immediately (the server round-trip + refetch is too slow to feel live on
   * some clients), then `_onFamilyState` drops each entry once the real state
   * catches up. Reverted if the service call fails.
   */
  @state() private _optimistic: Map<string, RenderableTask['status']> = new Map();
  /**
   * Optimistically-added tasks keyed by uid. A successful add injects the new
   * task here immediately (the family-state subscription is too slow to feel
   * live on some clients), then `_onFamilyState` drops each entry once the real
   * task with the same uid arrives. Self-cleared via `_addTimers` as a backstop.
   */
  @state() private _optimisticAdds: Map<string, RenderableTask> = new Map();
  /**
   * Optimistically-deleted task uids (tombstones). A successful delete hides the
   * row immediately — the delete service call resolves fast (direct
   * request/response), but the state push that removes the task lags on an idle
   * WKWebView kiosk, so without this the row lingers and gets re-tapped into an
   * already-deleted error. `_onFamilyState` drops each tombstone once the server
   * stops returning the task (delete confirmed).
   */
  @state() private _deletedUids: Set<string> = new Set();
  /**
   * Optimistic edits keyed by task uid. A successful save in the edit popover
   * replaces the rendered task with the post-edit version immediately — the
   * update succeeds server-side fast, but the state push carrying the new
   * summary/icon/recurrence lags on an idle WKWebView kiosk. `_onFamilyState`
   * drops each entry once the pushed task matches the edit, with a TTL backstop.
   */
  @state() private _optimisticEdits: Map<string, RenderableTask> = new Map();

  /** Optimistic rewards state (claims, tick deltas); a plain object, so mutate then requestUpdate(). */
  private _rewardsOverlay = new RewardsOverlay();

  /** Per-uid backstop timers that drop an unreconciled optimistic add. */
  private _addTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Per-uid backstop timers that drop an unreconciled optimistic edit. */
  private _editTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private _unsubFamily?: () => void;
  /**
   * Self-rescheduling timer that fires at the next local midnight. `_resolveMembers`
   * computes the "due today" window from `new Date()` at render time, but the card
   * only re-renders on reactive state changes — so a card left open overnight kept
   * showing the previous day's window (issue #68). The midnight `requestUpdate`
   * forces a fresh render and recomputes the window at the day boundary.
   */
  private _midnightTimer?: ReturnType<typeof setTimeout>;
  /**
   * Self-rescheduling timer that fires at the next afternoon/night threshold so a
   * card left open all day re-renders — and re-scrolls each column to the new
   * time-of-day section — when the clock crosses 12:00/19:00 (issue #68). Distinct
   * from the midnight timer, which owns the day-boundary window recompute (and,
   * via its re-render, recomputes the scroll bucket for the new day — typically
   * back to Morning, though custom thresholds like night_start '00:00' can keep it
   * unchanged).
   */
  private _scrollTimer?: ReturnType<typeof setTimeout>;

  /** Invoked by LucarneCardBase.setConfig(), which owns the error boundary. */
  protected applyConfig(config: LucarneChoresCardConfig) {
    // Legacy shape — pass through so render() can show the upgrade banner
    if ('kids' in config) {
      this._config = config;
      return;
    }
    if (!Array.isArray(config.members)) {
      throw new LucarneConfigError('lucarne-chores-card: members must be an array');
    }
    this._config = config;
    // Editing the auto-scroll thresholds on an already-connected card must re-arm
    // the timer so the next wakeup uses the new times (connectedCallback won't
    // fire again). Skipped on the initial pre-connect setConfig.
    if (this.isConnected) this._scheduleScrollRefresh();
  }

  static getConfigElement() {
    return document.createElement('lucarne-chores-card-editor');
  }

  getCardSize() {
    return 5;
  }

  getGridOptions() {
    // min_rows: HA clamps a fixed row count up to it, so avatars, a few tasks per
    // list and the streaks fit without scrolling the whole card (issue #156).
    return { columns: 12, rows: 'auto', min_rows: 7, min_columns: 6, max_columns: 12 };
  }

  static getStubConfig() {
    return {
      type: 'custom:lucarne-chores-card',
      title: 'Chores',
      members: [],
    };
  }

  connectedCallback() {
    super.connectedCallback();
    if (this.hass && !this._unsubFamily) {
      this._unsubFamily = subscribeFamilyState(this.hass, this._onFamilyState, { rewards: true });
    }
    this._scheduleMidnightRefresh();
    this._scheduleScrollRefresh();
  }

  /** Arm (or re-arm) a one-shot timer for the next day boundary that forces a
   *  re-render, then reschedules itself. Two boundaries matter and they are not the
   *  same instant: local midnight recomputes the "due today" window, and the
   *  integration's configured `reset_time` is when a crossed-out row stops counting
   *  as completed today (see `isCompletionStale`). The reset time only becomes known
   *  once the family state arrives, so `_onFamilyState` re-arms this when it changes. */
  private _scheduleMidnightRefresh() {
    if (this._midnightTimer) clearTimeout(this._midnightTimer);
    const resetTime = this._familyState?.resetTime ?? '';
    // msUntilNextDailyBoundary skips malformed entries, so an empty/garbled reset
    // time simply leaves midnight as the only boundary — always finite here.
    const ms = msUntilNextDailyBoundary(new Date(), ['00:00', resetTime]);
    this._midnightTimer = setTimeout(() => {
      this._midnightTimer = undefined;
      this.requestUpdate();
      this._scheduleMidnightRefresh();
    }, ms);
  }

  /** Arm (or re-arm) a one-shot timer for the next afternoon/night threshold that
   *  forces a re-render so each column re-scrolls to the new section, then
   *  reschedules itself. No-op when auto-scroll is disabled. */
  private _scheduleScrollRefresh() {
    if (this._scrollTimer) clearTimeout(this._scrollTimer);
    this._scrollTimer = undefined;
    if (!(this._config?.auto_scroll ?? true)) return;
    const afternoon = this._config?.afternoon_start ?? DEFAULT_AFTERNOON_START;
    const night = this._config?.night_start ?? DEFAULT_NIGHT_START;
    const ms = msUntilNextDailyBoundary(new Date(), [afternoon, night]);
    // Both thresholds malformed → no finite boundary; skip arming rather than
    // feed setTimeout a non-finite delay.
    if (!Number.isFinite(ms)) return;
    this._scrollTimer = setTimeout(() => {
      this._scrollTimer = undefined;
      this.requestUpdate();
      this._scheduleScrollRefresh();
    }, ms);
  }

  updated(changedProps: PropertyValues) {
    super.updated(changedProps);
    if (changedProps.has('hass') && this.hass && !this._unsubFamily) {
      this._unsubFamily = subscribeFamilyState(this.hass, this._onFamilyState, { rewards: true });
    }
  }

  /** Apply a freshly-pushed family state, reconciling optimistic overrides. */
  private _onFamilyState = (state: FamilyState) => {
    if (
      this._optimistic.size > 0 ||
      this._optimisticAdds.size > 0 ||
      this._deletedUids.size > 0 ||
      this._optimisticEdits.size > 0
    ) {
      const presentUids = new Set<string>();
      const presentByUid = new Map<string, RenderableTask>();
      const nextToggle = new Map(this._optimistic);
      for (const tasks of state.tasksByMember.values()) {
        for (const t of tasks) {
          presentUids.add(t.uid);
          presentByUid.set(t.uid, t);
          // Server caught up to the optimistic toggle — stop overriding.
          if (nextToggle.get(t.uid) === t.status) nextToggle.delete(t.uid);
        }
      }
      if (this._deletedUids.size > 0) {
        // Drop a tombstone once the server stops returning the task (delete
        // confirmed); keep it while the task is still present (delete pending).
        const nextDeleted = new Set<string>();
        for (const uid of this._deletedUids) {
          if (presentUids.has(uid)) nextDeleted.add(uid);
        }
        if (nextDeleted.size !== this._deletedUids.size) this._deletedUids = nextDeleted;
      }
      if (this._optimistic.size > 0) {
        // Drop overrides for tasks that no longer exist (e.g. a completed
        // one-off chore deleted by the daily reset) so the map can't grow stale.
        for (const uid of nextToggle.keys()) {
          if (!presentUids.has(uid)) nextToggle.delete(uid);
        }
        this._optimistic = nextToggle;
      }
      if (this._optimisticAdds.size > 0) {
        // Drop optimistic adds once the real task (same uid) shows up.
        const nextAdds = new Map(this._optimisticAdds);
        let changed = false;
        for (const uid of nextAdds.keys()) {
          if (presentUids.has(uid)) {
            nextAdds.delete(uid);
            this._clearAddTimeout(uid);
            changed = true;
          }
        }
        if (changed) this._optimisticAdds = nextAdds;
      }
      if (this._optimisticEdits.size > 0) {
        // Drop an edit override once the pushed task reflects the saved values,
        // or the task is gone (e.g. deleted), so the map can't grow stale.
        const nextEdits = new Map(this._optimisticEdits);
        let changed = false;
        for (const [uid, opt] of nextEdits) {
          const real = presentByUid.get(uid);
          if (!real || editMatches(real, opt)) {
            nextEdits.delete(uid);
            this._clearEditTimeout(uid);
            changed = true;
          }
        }
        if (changed) this._optimisticEdits = nextEdits;
      }
    }
    this._rewardsOverlay.reconcile(state.rewardsFetchedAt, state.rewards);
    if (!state.rewards) this._rewardsMember = null;
    const resetTimeChanged = this._familyState?.resetTime !== state.resetTime;
    this._familyState = state;
    // The reset boundary is a wakeup time; a change to it (first state delivery, or
    // an Options-flow edit) must re-arm the timer or the card keeps waking at the old one.
    if (resetTimeChanged && this.isConnected) this._scheduleMidnightRefresh();
  };

  private _handleTaskUpdated = (e: Event) => {
    const { task } = (e as CustomEvent<{ task: RenderableTask }>).detail;
    if (!task?.uid) return;
    this._optimisticEdits = new Map(this._optimisticEdits).set(task.uid, task);
    this._scheduleEditCleanup(task.uid);
  };

  /** Arm a backstop that drops an optimistic edit if it's never reconciled. */
  private _scheduleEditCleanup(uid: string) {
    this._clearEditTimeout(uid);
    this._editTimers.set(
      uid,
      setTimeout(() => {
        this._editTimers.delete(uid);
        if (this._optimisticEdits.has(uid)) {
          const next = new Map(this._optimisticEdits);
          next.delete(uid);
          this._optimisticEdits = next;
        }
      }, OPTIMISTIC_EDIT_TTL_MS),
    );
  }

  private _clearEditTimeout(uid: string) {
    const timer = this._editTimers.get(uid);
    if (timer !== undefined) {
      clearTimeout(timer);
      this._editTimers.delete(uid);
    }
  }

  private _handleTaskDeleted = (e: Event) => {
    const { uid } = (e as CustomEvent<{ uid: string }>).detail;
    if (!uid) return;
    // Also drop any optimistic add for the same uid so a just-added-then-deleted
    // task can't be re-injected by _resolveMembers before the server confirms.
    if (this._optimisticAdds.has(uid)) {
      const nextAdds = new Map(this._optimisticAdds);
      nextAdds.delete(uid);
      this._clearAddTimeout(uid);
      this._optimisticAdds = nextAdds;
    }
    this._deletedUids = new Set(this._deletedUids).add(uid);
  };

  private _handleTaskAdded = (e: Event) => {
    const { tasks } = (e as CustomEvent<{ tasks: RenderableTask[] }>).detail;
    if (!tasks?.length) return;
    const next = new Map(this._optimisticAdds);
    for (const t of tasks) {
      next.set(t.uid, t);
      this._scheduleAddCleanup(t.uid);
    }
    this._optimisticAdds = next;
  };

  /** Arm a backstop that drops an optimistic add if it's never reconciled. */
  private _scheduleAddCleanup(uid: string) {
    this._clearAddTimeout(uid);
    this._addTimers.set(
      uid,
      setTimeout(() => {
        this._addTimers.delete(uid);
        if (this._optimisticAdds.has(uid)) {
          const next = new Map(this._optimisticAdds);
          next.delete(uid);
          this._optimisticAdds = next;
        }
      }, OPTIMISTIC_ADD_TTL_MS),
    );
  }

  private _clearAddTimeout(uid: string) {
    const timer = this._addTimers.get(uid);
    if (timer !== undefined) {
      clearTimeout(timer);
      this._addTimers.delete(uid);
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this._unsubFamily?.();
    this._unsubFamily = undefined;
    if (this._midnightTimer) {
      clearTimeout(this._midnightTimer);
      this._midnightTimer = undefined;
    }
    if (this._scrollTimer) {
      clearTimeout(this._scrollTimer);
      this._scrollTimer = undefined;
    }
    for (const timer of this._addTimers.values()) clearTimeout(timer);
    this._addTimers.clear();
    for (const timer of this._editTimers.values()) clearTimeout(timer);
    this._editTimers.clear();
  }

  /** Server rewards with optimistic claims and tick deltas applied; null when unavailable. */
  private _overlaidRewards(): RewardsState | null {
    const server = this._familyState?.rewards;
    return server ? this._rewardsOverlay.apply(server) : null;
  }

  private _resolveMembers(): Array<{ member: MemberSummary; tasks: RenderableTask[]; notToday: RenderableTask[]; streak: number; balance: number | null; affordable: boolean; hasActiveRewards: boolean; hasPendingClaim: boolean }> {
    if (!this._config || !this._familyState) return [];
    const { members: slugs } = this._config;
    // Hidden members stay in `members` (to keep their slot in the editor's
    // ordering) but are skipped when rendering the card.
    const hidden = new Set(this._config.hidden_members ?? []);
    const showRoutines = this._config.show_routines ?? true;
    const showTasks = this._config.show_tasks ?? true;

    const now = new Date();
    const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

    // Replace a real task with its optimistic-edit version (full post-save task).
    // Applied before filtering so an edited type/due/owner routes correctly.
    const applyEdit = (t: RenderableTask): RenderableTask => this._optimisticEdits.get(t.uid) ?? t;

    // A completed chore whose completion predates the last reset boundary is left
    // over from an earlier day, not something the user just ticked off.
    //
    // Without this the only thing clearing a crossed-out row was
    // `reset_logic.async_perform_daily_reset`, which skips any item with no
    // `task_metadata` row (deliberately — Lucarne must not delete todo items it
    // does not own). Items added outside Lucarne therefore stayed on the card
    // permanently once completed, and since `buildRenderableTasks` synthesizes
    // `chore`/`anytime` for them, they all piled up in the Anytime bucket.
    //
    // **Chores only, and that is the whole point.** An un-adopted item is always
    // synthesized as a chore, so every row the reset skips lands in this branch, and
    // `reset_logic` deletes a completed chore outright — hiding one matches what the
    // reset would have done anyway.
    //
    // The narrowing exists to protect *routines*: `reset_logic` flips those back to
    // needs_action rather than deleting them, so a stale-completed routine can only
    // mean the reset never ran (HA down across `reset_time`; `automation_writer`
    // registers a plain `async_track_time_change` with no startup catch-up). Keep
    // rendering it crossed out, where the user can untick it, instead of hiding a
    // task that is about to be due again with no way to reach it from here.
    //
    // Rotating tasks are protected by routing, not by this check: the household
    // column hard-excludes them below, and the owner column pulls them from
    // `householdTasks`, which never passes through `passesOwnFilter`. `isStale` is
    // simply never asked about one.
    //
    // Deliberately evaluated against the *pre*-optimistic status: a task the user
    // just tapped is still `needs_action` on the server, so it passes here and
    // `applyOptimistic` crosses it out — the fresh tap can never be filtered by
    // its own (not yet written) timestamp.
    const resetTime = this._familyState.resetTime;
    const isStale = (t: RenderableTask): boolean =>
      t.status === 'completed' &&
      t.metadata.type === 'chore' &&
      isCompletionStale(t.completed, now, resetTime);

    // Household bucket is the source for rotating tasks; pulled once and reused.
    // Tombstoned (optimistically-deleted) uids are dropped here so they vanish
    // from both the household column and any owner's rotating list.
    const householdTasks = (this._familyState.tasksByMember.get('household') ?? [])
      .filter((t) => !this._deletedUids.has(t.uid))
      .map(applyEdit);

    const applyOptimistic = (t: RenderableTask): RenderableTask => {
      const optimistic = this._optimistic.get(t.uid);
      return optimistic && optimistic !== t.status ? { ...t, status: optimistic } : t;
    };

    // Shared predicate for a member's own (non-rotating) tasks: routines gate on
    // showRoutines; chores gate on showTasks and the due-today window. Applied to
    // both real and optimistically-added tasks so they're treated identically.
    const passesOwnFilter = (t: RenderableTask): boolean => {
      if (isStale(t)) return false;
      if (t.metadata.type === 'routine') {
        if (!showRoutines) return false;
        // A scheduled routine is only active on days its RRULE fires — the
        // isRoutineDueToday gate below mirrors the family-ready-pill and the
        // streak engine, both of which treat a routine as "scheduled today" only
        // when its recurrence is due. (The none/unknown fallback just below
        // intentionally diverges — see there.)
        const parsed = parseRRule(t.metadata.recurrence);
        // Two modes have no card-evaluable schedule: 'none' (empty/absent
        // recurrence — an unscheduled, legacy "every day" routine) and 'unknown'
        // (a recurrence valid server-side but outside the card's editable set,
        // e.g. MONTHLY-NTH BYDAY=5MO/-2MO which recurrence.py accepts but the JS
        // parser caps at {1,2,3,4,-1}). Keep both visible every day rather than
        // hiding an actionable task the card simply can't place on the calendar;
        // the integration's reset + streak math still evaluate the real RRULE.
        if (parsed.mode === 'none' || parsed.mode === 'unknown') return true;
        return isRoutineDueToday(parsed, now);
      }
      if (t.metadata.type === 'chore') {
        if (!showTasks) return false;
        if (t.due === null) return true;
        // Date-only strings (no 'T') must be parsed as local midnight to avoid UTC off-by-one in non-UTC timezones
        const dueDate = t.due.includes('T') ? new Date(t.due) : new Date(t.due + 'T00:00:00');
        return dueDate <= endOfToday;
      }
      // Rotating tasks live in the household bucket — always excluded from a member's own
      // allTasks (their member_slug is 'household', so they only appear in household bucket).
      // For the household column, we explicitly drop them so they don't double-render.
      return false;
    };

    // The routines passesOwnFilter hid only because their RRULE skips today.
    // They sit behind the column's collapsed "not due today" toggle so they can
    // still be reached to edit or delete (#133).
    const isNotToday = (t: RenderableTask): boolean => {
      if (!showRoutines || t.metadata.type !== 'routine' || isStale(t)) return false;
      const parsed = parseRRule(t.metadata.recurrence);
      if (parsed.mode === 'none' || parsed.mode === 'unknown') return false;
      return !isRoutineDueToday(parsed, now);
    };

    const rewards = this._overlaidRewards();
    const optimisticAdds = [...this._optimisticAdds.values()];
    const householdUids = new Set(householdTasks.map((t) => t.uid));

    const result: Array<{ member: MemberSummary; tasks: RenderableTask[]; notToday: RenderableTask[]; streak: number; balance: number | null; affordable: boolean; hasActiveRewards: boolean; hasPendingClaim: boolean }> = [];
    for (const slug of slugs) {
      if (hidden.has(slug)) continue;
      const member =
        slug === 'household'
          ? SYNTHETIC_HOUSEHOLD
          : (this._familyState.members.find((m) => m.slug === slug) ?? null);

      if (!member) continue;

      const allTasks = (this._familyState.tasksByMember.get(slug) ?? [])
        .filter((t) => !this._deletedUids.has(t.uid))
        .map(applyEdit);
      const existingUids = new Set(allTasks.map((t) => t.uid));
      const ownTasks = allTasks.filter(passesOwnFilter).map(applyOptimistic);
      const notToday = [
        ...allTasks,
        ...optimisticAdds.filter(
          (t) => t.metadata.member_slug === slug && !existingUids.has(t.uid) && !this._deletedUids.has(t.uid),
        ),
      ].filter(isNotToday);

      // Optimistic non-rotating adds for this column, filtered like real tasks and
      // skipped if the real task already arrived (belt-and-suspenders vs `_onFamilyState`).
      const optOwn = optimisticAdds.filter(
        (t) =>
          t.metadata.member_slug === slug &&
          t.metadata.type !== 'rotating' &&
          !existingUids.has(t.uid) &&
          !this._deletedUids.has(t.uid) &&
          passesOwnFilter(t),
      );

      let tasks: RenderableTask[];
      if (slug === 'household') {
        // Household column: rotating tasks are shown in their owner's column only.
        tasks = [...ownTasks, ...optOwn];
      } else {
        // Non-household column: pull rotating tasks from the household bucket for this owner.
        // Gate by showTasks (same toggle as chores) per spec.
        const rotatingForMember = showTasks
          ? householdTasks
              .filter((t) => t.metadata.type === 'rotating' && t.metadata.current_owner === slug)
              .map(applyOptimistic)
          : [];
        // Optimistic rotating adds owned by this member (live in the household bucket).
        const optRotating = showTasks
          ? optimisticAdds.filter(
              (t) =>
                t.metadata.type === 'rotating' &&
                t.metadata.current_owner === slug &&
                !householdUids.has(t.uid) &&
                !this._deletedUids.has(t.uid),
            )
          : [];
        tasks = [...ownTasks, ...rotatingForMember, ...optOwn, ...optRotating];
      }

      const streak = this._familyState.streakByMember.get(slug) ?? 0;
      // The household list is not a member: no balance, and claim_reward rejects it.
      const balance = rewards && slug !== 'household' ? (rewards.balances[slug] ?? 0) : null;
      result.push({
        member,
        tasks,
        notToday,
        streak,
        balance,
        affordable: rewards !== null && balance !== null && affordableRewards(rewards.rewards, balance).length > 0,
        hasActiveRewards: rewards?.rewards.some((r) => !r.archived) ?? false,
        hasPendingClaim:
          rewards?.claims.some(
            (c) =>
              c.status === 'pending' &&
              (c.claimer_slug === slug || c.contributors.some((p) => p.member_slug === slug)),
          ) ?? false,
      });
    }
    return result;
  }

  private async _handleTaskToggle(e: Event) {
    const { task } = (e as CustomEvent<{ task: RenderableTask }>).detail;
    if (!this.hass || !this._familyState) return;

    const newStatus = task.status === 'completed' ? 'needs_action' : 'completed';
    const ownerEntityId =
      task.metadata.member_slug === 'household'
        ? 'todo.lucarne_household'
        : (this._familyState.members.find((m) => m.slug === task.metadata.member_slug)?.todo_entity_id ?? '');

    if (!ownerEntityId) return;

    // Flip the row immediately; the subscription reconciles once the server
    // confirms. Revert if the service call fails so the UI stays truthful.
    this._optimistic = new Map(this._optimistic).set(task.uid, newStatus);
    try {
      await this.hass.callService('todo', 'update_item', { item: task.uid, status: newStatus }, { entity_id: ownerEntityId });
    } catch (err) {
      const reverted = new Map(this._optimistic);
      reverted.delete(task.uid);
      this._optimistic = reverted;
      throw err;
    }
    this._recordTickDelta(task, newStatus === 'completed');
  }

  /** Display approximation of the server's earn/revoke; the next fetch corrects it. */
  private _recordTickDelta(task: RenderableTask, completed: boolean) {
    const points = task.metadata.points ?? 0;
    if (points <= 0 || !this._familyState?.rewards) return;
    const member =
      task.metadata.type === 'rotating' ? (task.metadata.current_owner ?? '') : task.metadata.member_slug;
    if (!member || member === 'household') return;
    this._rewardsOverlay.addTickDelta(task.uid, member, completed ? points : -points);
    this.requestUpdate();
  }

  private _handleAddTask(e: Event) {
    const { memberSlug } = (e as CustomEvent<{ memberSlug: string }>).detail;
    if (!this._familyState) return;
    const member =
      memberSlug === 'household'
        ? SYNTHETIC_HOUSEHOLD
        : (this._familyState.members.find((m) => m.slug === memberSlug) ?? null);
    if (member) this._addTaskMember = member;
  }

  private _handleRewardsOpen = (e: Event) => {
    const { memberSlug } = (e as CustomEvent<{ memberSlug: string }>).detail;
    const member = this._familyState?.members.find((m) => m.slug === memberSlug);
    if (member && this._familyState?.rewards) this._rewardsMember = member;
  };

  private _handleRewardClaimed = (e: Event) => {
    this._rewardsOverlay.addClaim((e as CustomEvent<{ claim: RewardClaim }>).detail.claim);
    this.requestUpdate();
  };

  private _handleClaimCancelled = (e: Event) => {
    this._rewardsOverlay.resolveClaim((e as CustomEvent<{ claimId: number }>).detail.claimId, 'cancelled');
    this.requestUpdate();
  };

  /** Unmount the rewards modal and hand focus back to the pill that opened it. */
  private _closeRewards = async () => {
    const slug = this._rewardsMember?.slug;
    this._rewardsMember = null;
    await this.updateComplete;
    const columns = Array.from(this.renderRoot.querySelectorAll('lucarne-member-column'));
    const col = columns.find((c) => (c as unknown as { member?: MemberSummary }).member?.slug === slug);
    const pill = col?.shadowRoot?.querySelector('lucarne-reward-balance-pill');
    (pill?.shadowRoot?.querySelector('button') as HTMLElement | null)?.focus();
  };

  private _handleLongPress(e: Event) {
    const { task } = (e as CustomEvent<{ task: RenderableTask }>).detail;
    this._editTask = task;
  }

  protected renderContent() {
    if (!this._config) return html``;

    // Old config detection (kids key)
    if ('kids' in this._config) {
      return html`
        <ha-card>
          <div class="error-block">
            <strong>Card upgraded</strong>
            This card was upgraded. Install the Lucarne Family integration and update your YAML.
          </div>
        </ha-card>
      `;
    }

    const title = this._config.title ?? 'Chores';
    const showRoutines = this._config.show_routines ?? true;
    const showTasks = this._config.show_tasks ?? true;
    const showStreak = this._config.show_streak ?? true;
    const showRewards = this._config.show_rewards ?? true;
    const hideNames = this._config.hide_names ?? false;
    const autoScroll = this._config.auto_scroll ?? true;
    const scrollBucket = autoScroll
      ? currentScrollBucket(
          new Date(),
          this._config.afternoon_start ?? DEFAULT_AFTERNOON_START,
          this._config.night_start ?? DEFAULT_NIGHT_START,
        )
      : '';

    if (this._familyState === null) {
      return html`<ha-card><div class="loading">Loading…</div></ha-card>`;
    }

    if (this._familyState.integrationError !== null) {
      return html`
        <ha-card>
          <div class="error-block">
            <strong>Lucarne Family integration not set up</strong>
            Install it in Settings → Devices &amp; Services.
          </div>
        </ha-card>
      `;
    }

    const resolvedMembers = this._resolveMembers();
    const allMembers = [...this._familyState.members, SYNTHETIC_HOUSEHOLD];

    return html`
      <ha-card>
        <div class="card-header">
          <h2 class="card-title">${title}</h2>
        </div>
        <div
          class="members-grid"
          @add-task-clicked=${this._handleAddTask}
          @task-toggle=${this._handleTaskToggle}
          @task-long-press=${this._handleLongPress}
          @task-edit=${this._handleLongPress}
          @rewards-open=${this._handleRewardsOpen}
        >
          ${resolvedMembers.map(({ member, tasks, notToday, streak, balance, affordable, hasActiveRewards, hasPendingClaim }) => html`
            <div class="member-cell">
              <lucarne-member-column
                .member=${member}
                .tasks=${tasks}
                .notTodayTasks=${notToday}
                .streak=${streak}
                .members=${allMembers}
                ?show-routines=${showRoutines}
                ?show-tasks=${showTasks}
                ?show-streak=${showStreak}
                ?show-rewards=${showRewards}
                .balance=${balance}
                .affordable=${affordable}
                ?has-active-rewards=${hasActiveRewards}
                ?has-pending-claim=${hasPendingClaim}
                ?hide-name=${hideNames}
                scroll-to-bucket=${scrollBucket}
              ></lucarne-member-column>
            </div>
          `)}
        </div>
      </ha-card>

      ${this._addTaskMember !== null
        ? html`
            <lucarne-add-task-popover
              .hass=${this.hass}
              .member=${this._addTaskMember}
              .members=${allMembers}
              .isAdmin=${this._familyState?.rewards?.is_admin ?? false}
              @task-added=${this._handleTaskAdded}
              @popover-close=${() => { this._addTaskMember = null; }}
            ></lucarne-add-task-popover>
          `
        : ''}

      ${this._rewardsMember !== null && this._overlaidRewards() !== null
        ? html`
            <lucarne-rewards-modal
              .hass=${this.hass}
              .member=${this._rewardsMember}
              .members=${this._familyState!.members}
              .rewards=${this._overlaidRewards()!}
              @reward-claimed=${this._handleRewardClaimed}
              @claim-cancelled=${this._handleClaimCancelled}
              @popover-close=${this._closeRewards}
            ></lucarne-rewards-modal>
          `
        : ''}

      ${this._editTask !== null
        ? html`
            <lucarne-edit-task-popover
              .hass=${this.hass}
              .task=${this._editTask}
              .members=${allMembers}
              .isAdmin=${this._familyState?.rewards?.is_admin ?? false}
              @task-updated=${this._handleTaskUpdated}
              @task-deleted=${this._handleTaskDeleted}
              @popover-close=${() => { this._editTask = null; }}
            ></lucarne-edit-task-popover>
          `
        : ''}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'lucarne-chores-card': LucarneChoresCard;
  }
}
