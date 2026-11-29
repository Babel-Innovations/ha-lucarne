import { LitElement, html, css } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { MemberSummary, RenderableTask, TimeOfDay } from '../shared/types.js';
import { coerceTimeOfDay } from '../shared/types.js';
import { iconTimeMorning, iconTimeAfternoon, iconTimeNight } from '../shared/icons.js';

import './member-avatar.js';
import './task-row.js';
import './streak-display.js';
import './reward-balance-pill.js';
import './celebration-overlay.js';

// Display order for the time-of-day bucket sections (routines + one-off
// chores share these buckets). Anytime is last so dated buckets surface first.
const TIME_OF_DAY_ORDER: readonly TimeOfDay[] = ['morning', 'afternoon', 'night', 'anytime'];
const TIME_OF_DAY_LABELS: Record<TimeOfDay, string> = {
  morning: 'Morning',
  afternoon: 'Afternoon',
  night: 'Night',
  anytime: 'Anytime',
};

// Weather-style glyph per dated bucket; 'anytime' stays icon-less.
const TIME_OF_DAY_ICONS: Partial<Record<TimeOfDay, typeof iconTimeMorning>> = {
  morning: iconTimeMorning,
  afternoon: iconTimeAfternoon,
  night: iconTimeNight,
};

function choreCompare(a: RenderableTask, b: RenderableTask): number {
  if (a.due && b.due) return a.due.localeCompare(b.due);
  if (a.due) return -1;
  if (b.due) return 1;
  return a.summary.localeCompare(b.summary);
}

// Routines list first (alpha) then one-off chores and rotating tasks (by due date
// / alpha), so recurring items stay above ad-hoc tasks.
function orderByType(tasks: RenderableTask[]): RenderableTask[] {
  const routines = tasks
    .filter((t) => t.metadata.type === 'routine')
    .sort((a, b) => a.summary.localeCompare(b.summary));
  const rest = tasks.filter((t) => t.metadata.type !== 'routine').sort(choreCompare);
  return [...routines, ...rest];
}

// Completed rows sink below the active ones *within their own bucket*, so the
// time-of-day grouping still means something — a finished Morning task does not
// jump past the Night section. Type ordering applies inside each half, which is
// what keeps a ticked-off routine from pinning itself to the top of the section
// (routines sort ahead of chores, so before this it did exactly that).
function sortWithinBucket(tasks: RenderableTask[]): RenderableTask[] {
  const active = orderByType(tasks.filter((t) => t.status !== 'completed'));
  const done = orderByType(tasks.filter((t) => t.status === 'completed'));
  return [...active, ...done];
}

// Bucket every task — routines AND one-off chores — by its time_of_day, so a
// chore tagged "morning" sits in the Morning section alongside routines instead
// of a separate "Tasks" pile.
function bucketTasks(tasks: RenderableTask[]): Array<{ bucket: TimeOfDay; tasks: RenderableTask[] }> {
  const byBucket = new Map<TimeOfDay, RenderableTask[]>();
  for (const t of tasks) {
    // coerceTimeOfDay collapses unrecognized values (typos, future enum
    // extensions, legacy imports that bypassed the voluptuous validator)
    // into 'anytime', so a stray value never silently drops the task.
    const bucket = coerceTimeOfDay(t.metadata.time_of_day);
    const arr = byBucket.get(bucket) ?? [];
    arr.push(t);
    byBucket.set(bucket, arr);
  }
  const result: Array<{ bucket: TimeOfDay; tasks: RenderableTask[] }> = [];
  for (const bucket of TIME_OF_DAY_ORDER) {
    const bucketTasks = byBucket.get(bucket);
    if (!bucketTasks || bucketTasks.length === 0) continue;
    result.push({ bucket, tasks: sortWithinBucket(bucketTasks) });
  }
  return result;
}

@customElement('lucarne-member-column')
export class LucarneMemberColumn extends LitElement {
  static styles = css`
    :host {
      display: block;
      position: relative;
      height: 100%;
    }
    .column {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 16px 12px;
      position: relative;
      height: 100%;
      box-sizing: border-box;
    }
    .header {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      padding-bottom: 12px;
      border-bottom: 1px solid rgba(0, 0, 0, 0.07);
      margin-bottom: 8px;
      flex: 0 0 auto;
    }
    .member-name {
      font-size: clamp(1rem, 1.5vw, 1.25rem);
      font-weight: 700;
      color: var(--primary-text-color, #212121);
      font-family: var(--primary-font-family, sans-serif);
      text-align: center;
    }
    .add-task-btn {
      position: absolute;
      top: 8px;
      right: 8px;
      z-index: 2;
      width: 32px;
      height: 32px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: none;
      border: 1px dashed rgba(0, 0, 0, 0.25);
      border-radius: 50%;
      font-size: 1.35rem;
      line-height: 1;
      color: var(--secondary-text-color, #727272);
      cursor: pointer;
    }
    .add-task-btn:hover {
      background: rgba(0, 0, 0, 0.04);
    }
    /* List region: flex:1 pushes the streak to the bottom of every column (so
       streaks align across equal-height columns). At Auto height the list shows
       every task; in a fixed-height grid cell it shrinks to fit and scrolls, but
       never below about two tasks, so a short cell scrolls the card instead of
       hiding the list (issue #156). */
    .lists {
      display: flex;
      flex-direction: column;
      gap: 4px;
      flex: 1 1 auto;
      min-height: 112px;
      overflow-y: auto;
    }
    .section {
      display: flex;
      flex-direction: column;
    }
    .section-header {
      display: flex;
      align-items: center;
      gap: 4px;
      font-size: 0.7rem;
      font-weight: 600;
      color: var(--secondary-text-color, #727272);
      text-transform: uppercase;
      letter-spacing: 0.05em;
      padding: 6px 4px 2px;
    }
    .section-icon {
      display: inline-flex;
      flex-shrink: 0;
    }
    .section-icon svg {
      width: 14px;
      height: 14px;
    }
    .not-today-toggle {
      align-self: flex-start;
      background: none;
      border: none;
      padding: 8px 4px 2px;
      font: inherit;
      font-size: 0.7rem;
      font-weight: 600;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      color: var(--secondary-text-color, #727272);
      opacity: 0.8;
      cursor: pointer;
    }
    /* Stats bar: streak and points as equal halves of one capsule tinted with
       the member's colour. Fixed height so the bars line up across columns
       whether or not a column has the points half. */
    .streak-area {
      flex: 0 0 auto;
      display: flex;
      align-items: stretch;
      min-height: 64px;
      margin-top: 8px;
      border-radius: 16px;
      overflow: hidden;
      position: relative;
      isolation: isolate;
    }
    /* A pseudo-element tint rather than color-mix(): the iPadOS 15 floor lacks it. */
    .streak-area::before {
      content: '';
      position: absolute;
      inset: 0;
      z-index: -1;
      background: var(--member-color, #9e9e9e);
      opacity: 0.12;
    }
    .streak-area > * {
      flex: 1 1 0;
      min-width: 0;
    }
    .streak-area > * + * {
      border-left: 1px solid var(--divider-color, rgba(0, 0, 0, 0.12));
    }
  `;

  @property({ attribute: false }) member!: MemberSummary;
  @property({ attribute: false }) tasks: RenderableTask[] = [];
  /** Scheduled routines not due today, behind a collapsed toggle so they can be edited or deleted (#133). */
  @property({ attribute: false }) notTodayTasks: RenderableTask[] = [];
  @property({ attribute: false }) members: MemberSummary[] = [];
  @property({ type: Number }) streak = 0;
  @property({ type: Boolean, attribute: 'show-routines' }) showRoutines = true;
  @property({ type: Boolean, attribute: 'show-tasks' }) showTasks = true;
  @property({ type: Boolean, attribute: 'show-streak' }) showStreak = true;
  /** Points balance; null hides the pill (rewards unavailable, or the household column). */
  @property({ attribute: false }) balance: number | null = null;
  @property({ type: Boolean }) affordable = false;
  @property({ type: Boolean, attribute: 'has-active-rewards' }) hasActiveRewards = false;
  /** Keeps a 0-point pill open so a pending claim on an archived reward stays cancellable. */
  @property({ type: Boolean, attribute: 'has-pending-claim' }) hasPendingClaim = false;
  @property({ type: Boolean, attribute: 'show-rewards' }) showRewards = false;
  @property({ type: Boolean, attribute: 'hide-name' }) hideName = false;
  /** Time-of-day bucket to auto-scroll the list to ('morning' | 'afternoon' |
   *  'night'); empty disables auto-scroll. The card recomputes this from the
   *  clock + configured thresholds and only changes it when the bucket changes,
   *  so a routine/task re-render never yanks a manually-scrolled column. */
  @property({ attribute: 'scroll-to-bucket' }) scrollToBucket = '';

  @state() private _celebrating = false;
  @state() private _notTodayOpen = false;
  private _celebrationTimer: ReturnType<typeof setTimeout> | null = null;
  private _lastAllRoutinesDone: boolean | null = null;
  private _scrollRaf: ReturnType<typeof requestAnimationFrame> | null = null;
  /** True while we still owe an auto-scroll for the current bucket. Kept set
   *  until the column actually has layout (clientHeight > 0), so a hidden /
   *  zero-height container — e.g. the card rendered on a not-yet-visible
   *  dashboard view, or before async avatars/rows reflow the sections — doesn't
   *  strand the column at the top. Cleared once delivered so manual scrolling
   *  afterwards isn't yanked back. */
  private _pendingScrollBucket = false;
  /** Watches `.lists` so a queued scroll re-applies when the column finally
   *  gets laid out (hidden→visible) or its content height settles. */
  private _listsResizeObs?: ResizeObserver;

  updated(changed: Map<string, unknown>) {
    super.updated(changed);
    // Auto-scroll only when the target bucket actually changes (initial set or a
    // time-boundary crossing) — never on a plain task/state re-render, so tapping
    // a row doesn't jerk a manually-scrolled column back.
    if (changed.has('scrollToBucket')) this._onScrollBucketChanged();
    if (!changed.has('tasks')) return;
    const routines = this.tasks.filter((t) => t.metadata.type === 'routine');
    if (routines.length === 0) return;
    const allDone = routines.every((t) => t.status === 'completed');
    if (this._lastAllRoutinesDone === null) {
      // First observation — record baseline without triggering celebration
      this._lastAllRoutinesDone = allDone;
      return;
    }
    if (!this._lastAllRoutinesDone && allDone) {
      this._triggerCelebration();
    }
    this._lastAllRoutinesDone = allDone;
  }

  private _triggerCelebration() {
    this._celebrating = true;
    if (this._celebrationTimer) clearTimeout(this._celebrationTimer);
    this._celebrationTimer = setTimeout(() => {
      this._celebrating = false;
      this._celebrationTimer = null;
      this.requestUpdate();
    }, 2200);
    this.requestUpdate();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this._celebrationTimer) clearTimeout(this._celebrationTimer);
    if (this._scrollRaf !== null) {
      cancelAnimationFrame(this._scrollRaf);
      this._scrollRaf = null;
    }
    this._listsResizeObs?.disconnect();
  }

  /** React to a new target bucket (initial set or a time-boundary crossing).
   *  Arms a pending scroll and applies it on the next frame, and attaches the
   *  resize observer so it re-applies as the column lays out — landing even when
   *  the card first rendered hidden/zero-height. A bucket change always runs
   *  through here (including the card's midnight/threshold timers, even while the
   *  element is detached), so the observer is (re)attached whenever there is work
   *  to do. An empty bucket (auto-scroll off) cancels any in-flight frame and
   *  detaches the observer so it can't fire a stray scroll. */
  private _onScrollBucketChanged() {
    if (!this.scrollToBucket) {
      this._pendingScrollBucket = false;
      if (this._scrollRaf !== null) {
        cancelAnimationFrame(this._scrollRaf);
        this._scrollRaf = null;
      }
      this._listsResizeObs?.disconnect();
      return;
    }
    this._pendingScrollBucket = true;
    // Defer the first attempt to the next frame: the per-task <lucarne-task-row>
    // children render on their own update cycle (a microtask), so a synchronous
    // read here would measure `offsetTop` against zero-height sections. (#68)
    if (this._scrollRaf !== null) cancelAnimationFrame(this._scrollRaf);
    this._scrollRaf = requestAnimationFrame(() => {
      this._scrollRaf = null;
      this._tryApplyScroll();
    });
    this._observeListsResize();
  }

  /** Scroll the `.lists` container so the section for `scrollToBucket` sits at the
   *  top. If that bucket has no tasks (no section rendered) fall through to the
   *  next non-empty section in display order. When no section at or after the
   *  target exists, leave the scroll position untouched (a 'morning' target with a
   *  morning section present naturally lands at the top). Once the column has real
   *  layout the scroll is considered delivered: the pending flag clears (so a later
   *  manual scroll or content reflow isn't yanked back) and the observer detaches
   *  (nothing left to re-apply). Before that — a hidden/zero-height container — it
   *  stays pending so the observer keeps trying as the column becomes visible. */
  private _tryApplyScroll() {
    if (!this._pendingScrollBucket || !this.scrollToBucket) return;
    const lists = this.renderRoot.querySelector('.lists') as HTMLElement | null;
    if (!lists) return;
    const target = this._sectionForBucket(lists);
    if (target) lists.scrollTop = target.offsetTop - lists.offsetTop;
    if (lists.clientHeight > 0) {
      this._pendingScrollBucket = false;
      this._listsResizeObs?.disconnect();
    }
  }

  /** Lazily create and attach the `.lists` resize observer. Only called while a
   *  scroll is pending; detached again in `_tryApplyScroll` once delivered (and on
   *  disable/disconnect), so the observer is never live without work to do.
   *  Re-observing the same element is a no-op, so re-arming is safe. */
  private _observeListsResize() {
    if (typeof ResizeObserver === 'undefined') return;
    const lists = this.renderRoot?.querySelector('.lists') as HTMLElement | null;
    if (!lists) return;
    if (!this._listsResizeObs) {
      this._listsResizeObs = new ResizeObserver(() => this._tryApplyScroll());
    }
    this._listsResizeObs.observe(lists);
  }

  /** First rendered `.section` at or after `scrollToBucket` in display order. */
  private _sectionForBucket(lists: HTMLElement): HTMLElement | null {
    const start = TIME_OF_DAY_ORDER.indexOf(this.scrollToBucket as TimeOfDay);
    if (start < 0) return null;
    for (const bucket of TIME_OF_DAY_ORDER.slice(start)) {
      const el = lists.querySelector(`.section[data-bucket="${bucket}"]`) as HTMLElement | null;
      if (el) return el;
    }
    return null;
  }

  render() {
    if (!this.member) return html``;

    // Honor the per-type visibility toggles, then bucket the survivors by
    // time-of-day. The card already pre-filters, but keeping the gate here
    // means the component stays correct when driven directly (and in tests).
    const visibleTasks = this.tasks.filter((t) => {
      if (t.metadata.type === 'routine') return this.showRoutines;
      if (t.metadata.type === 'chore') return this.showTasks;
      if (t.metadata.type === 'rotating') return this.showTasks;
      return false;
    });
    const buckets = bucketTasks(visibleTasks);

    return html`
      <div class="column" style="--member-color:${this.member.color}">
        <lucarne-celebration-overlay
          kid-slug=${this.member.slug}
          ?active=${this._celebrating}
        ></lucarne-celebration-overlay>

        <button
          class="add-task-btn"
          @click=${this._onAddTask}
          aria-label="Add task for ${this.member.name}"
        ><span aria-hidden="true">+</span></button>

        <div class="header">
          <lucarne-member-avatar
            name=${this.member.name}
            color=${this.member.color}
            .avatar=${this.member.avatar}
          ></lucarne-member-avatar>
          ${this.hideName
            ? ''
            : html`<div class="member-name">${this.member.name}</div>`}
        </div>

        <div class="lists">
          ${buckets.map(({ bucket, tasks }) => html`
            <div class="section" data-bucket=${bucket}>
              <div class="section-header">
                ${TIME_OF_DAY_ICONS[bucket]
                  ? html`<span class="section-icon">${TIME_OF_DAY_ICONS[bucket]}</span>`
                  : ''}
                ${TIME_OF_DAY_LABELS[bucket]}
              </div>
              ${tasks.map((t) => html`
                <lucarne-task-row
                  .task=${t}
                  .memberColor=${this.member.color}
                  .members=${this.members}
                ></lucarne-task-row>
              `)}
            </div>
          `)}
          ${this._renderNotToday()}
        </div>

        ${this._renderBottom()}
      </div>
    `;
  }

  private _renderBottom() {
    const showPill =
      this.showRewards &&
      this.balance !== null &&
      (this.balance !== 0 || this.hasActiveRewards || this.hasPendingClaim);
    if (!this.showStreak && !showPill) return '';
    return html`
      <div class="streak-area">
        ${this.showStreak
          ? html`<lucarne-streak-display .streak=${this.streak}></lucarne-streak-display>`
          : ''}
        ${showPill
          ? html`<lucarne-reward-balance-pill
              .balance=${this.balance as number}
              .affordable=${this.affordable}
              member-name=${this.member.name}
              member-slug=${this.member.slug}
            ></lucarne-reward-balance-pill>`
          : ''}
      </div>
    `;
  }

  private _renderNotToday() {
    if (!this.showRoutines || this.notTodayTasks.length === 0) return '';
    const count = this.notTodayTasks.length;
    return html`
      <div class="section not-today">
        <button
          class="not-today-toggle"
          aria-expanded=${this._notTodayOpen}
          @click=${() => (this._notTodayOpen = !this._notTodayOpen)}
        >
          ${count} not due today <span aria-hidden="true">${this._notTodayOpen ? '▴' : '▾'}</span>
        </button>
        ${this._notTodayOpen
          ? this.notTodayTasks.map((t) => html`
              <lucarne-task-row
                not-today
                .task=${t}
                .memberColor=${this.member.color}
                .members=${this.members}
              ></lucarne-task-row>
            `)
          : ''}
      </div>
    `;
  }

  private _onAddTask() {
    this.dispatchEvent(
      new CustomEvent('add-task-clicked', {
        detail: { memberSlug: this.member.slug },
        bubbles: true,
        composed: true,
      }),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'lucarne-member-column': LucarneMemberColumn;
  }
}
