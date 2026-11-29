import type { ClaimStatus, RewardClaim, RewardItem, RewardsSettings, RewardsState } from './types.js';

/**
 * How long an override outlives its mutation if no fetch ever confirms it.
 * Sized above the family-state poll interval (~20s) so one refresh normally
 * lands first; the mutation is on the server regardless.
 */
const OVERRIDE_TTL_MS = 30_000;

type Override =
  | { kind: 'resolveClaim'; claimId: number; status: Exclude<ClaimStatus, 'pending'>; appliedAt: number }
  | { kind: 'addClaim'; claim: RewardClaim; appliedAt: number }
  | { kind: 'tickDelta'; uid: string; member: string; points: number; appliedAt: number }
  | { kind: 'grant'; member: string; points: number; ledgerId?: number; appliedAt: number }
  | { kind: 'addReward'; reward: RewardItem; appliedAt: number }
  | { kind: 'editReward'; id: number; fields: Partial<RewardItem>; appliedAt: number }
  | { kind: 'archiveReward'; id: number; appliedAt: number }
  | { kind: 'settings'; settings: RewardsSettings; appliedAt: number };

/** Whether a snapshot at `watermark` already holds the grant's ledger row. */
function inLedger(o: { ledgerId?: number }, watermark: number | undefined): boolean {
  return o.ledgerId !== undefined && watermark !== undefined && watermark >= o.ledgerId;
}

/** Statuses that hand the claim's reserved points back to its contributors. */
const RELEASING: ReadonlySet<ClaimStatus> = new Set(['rejected', 'cancelled', 'refunded']);

/**
 * Optimistic overrides for rewards state, applied over the last server payload.
 *
 * A plain class, not Lit state: recording an override re-renders nothing, so the
 * owning card must `requestUpdate()` after every mutation (see Phase 3 spec,
 * "RewardsOverlay"). Record an override only after its service call resolved.
 */
export class RewardsOverlay {
  private overrides: Override[] = [];

  /** The owning card's re-render. A callback, not a DOM event: a tab whose service
   *  call resolves after the user switched tabs is detached, and its event would
   *  never reach the card. */
  onChange: (() => void) | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  /** Call after recording overrides, so the owning card re-renders. */
  changed(): void {
    this.onChange?.();
  }

  resolveClaim(claimId: number, status: Exclude<ClaimStatus, 'pending'>): void {
    this.overrides.push({ kind: 'resolveClaim', claimId, status, appliedAt: this.now() });
  }

  addClaim(claim: RewardClaim): void {
    this.overrides.push({ kind: 'addClaim', claim, appliedAt: this.now() });
  }

  /** A task tick (+points) or untick (-points); each is kept and summed by `apply`. */
  addTickDelta(uid: string, member: string, points: number): void {
    this.overrides.push({ kind: 'tickDelta', uid, member, points, appliedAt: this.now() });
  }

  /** `ledgerId` is the grant's row, from the service response: a snapshot whose
   *  `ledger_watermark` reaches it already counts the grant, however early it was sent. */
  addGrant(member: string, points: number, ledgerId?: number): void {
    this.overrides.push({ kind: 'grant', member, points, ledgerId, appliedAt: this.now() });
  }

  addReward(reward: RewardItem): void {
    this.overrides.push({ kind: 'addReward', reward, appliedAt: this.now() });
  }

  editReward(id: number, fields: Partial<RewardItem>): void {
    this.overrides.push({ kind: 'editReward', id, fields, appliedAt: this.now() });
  }

  archiveReward(id: number): void {
    this.overrides.push({ kind: 'archiveReward', id, appliedAt: this.now() });
  }

  setSettings(settings: RewardsSettings): void {
    this.overrides.push({ kind: 'settings', settings, appliedAt: this.now() });
  }

  /**
   * Drop every override whose `appliedAt < fetchedAt` (that fetch was sent after
   * the mutation succeeded, so the server state already includes it), plus any
   * override older than 30 s.
   *
   * Task ticks are the exception when `server` reports `open_earns`: the to-do
   * update resolves before the completion listener writes the earn, so a fetch
   * sent after it can still predate the ledger row. A tick's deltas stay until a
   * fetch sent after its latest one agrees with it (see `_tickAdjustments`); an
   * older snapshot re-emitted by a to-do push can match by accident.
   */
  reconcile(fetchedAt: number, server?: RewardsState | null): void {
    const now = this.now();
    const open = server?.open_earns ? new Set(server.open_earns) : null;
    const settled = new Set<string>();
    if (open) {
      for (const [uid, latest] of this._latestTicks()) {
        if (latest.appliedAt < fetchedAt && (latest.points > 0) === open.has(uid)) settled.add(uid);
      }
    }
    const watermark = server?.ledger_watermark;
    this.overrides = this.overrides.filter((o) => {
      if (now - o.appliedAt > OVERRIDE_TTL_MS) return false;
      if (o.kind === 'tickDelta' && open) return !settled.has(o.uid);
      if (o.kind === 'grant' && inLedger(o, watermark)) return false;
      return o.appliedAt >= fetchedAt;
    });
  }

  /** The newest tick override per task uid. */
  private _latestTicks(): Map<string, Extract<Override, { kind: 'tickDelta' }>> {
    const latest = new Map<string, Extract<Override, { kind: 'tickDelta' }>>();
    for (const o of this.overrides) if (o.kind === 'tickDelta') latest.set(o.uid, o);
    return latest;
  }

  /**
   * Balance adjustments for pending ticks against a server that reports
   * `open_earns`: only each task's latest tick counts, and only for as long as
   * the server's earn state differs from it, so a tick-untick-tick run lands on
   * one earn whichever ledger writes have landed.
   */
  private _tickAdjustments(open: Set<string>): Map<string, number> {
    const byMember = new Map<string, number>();
    for (const [uid, latest] of this._latestTicks()) {
      const want = latest.points > 0;
      if (want === open.has(uid)) continue;
      byMember.set(latest.member, (byMember.get(latest.member) ?? 0) + latest.points);
    }
    return byMember;
  }

  /** Server state with the surviving overrides applied. Never mutates `server`. */
  apply(server: RewardsState): RewardsState {
    if (this.overrides.length === 0) return server;
    let claims = [...server.claims];
    const balances = { ...server.balances };
    let rewards = server.rewards.map((r) => ({ ...r }));
    let settings = server.settings;
    const open = server.open_earns ? new Set(server.open_earns) : null;
    if (open) {
      for (const [member, points] of this._tickAdjustments(open)) {
        balances[member] = (balances[member] ?? 0) + points;
      }
    }

    for (const o of this.overrides) {
      switch (o.kind) {
        case 'resolveClaim': {
          const claim = claims.find((c) => c.id === o.claimId);
          // A fetch sent mid-mutation can already show the claim resolved (shares
          // refunded); only a claim still in the status this action starts from needs it.
          if (!claim || claim.status !== (o.status === 'refunded' ? 'approved' : 'pending')) break;
          // Kept with its new status, not dropped: History offers Refund only on a
          // claim it finds `approved`, and every pending list filters by status.
          claims = claims.map((c) => (c.id === o.claimId ? { ...c, status: o.status } : c));
          if (RELEASING.has(o.status)) {
            for (const c of claim.contributors) {
              balances[c.member_slug] = (balances[c.member_slug] ?? 0) + c.share;
            }
          }
          break;
        }
        case 'addClaim':
          if (claims.some((c) => c.id === o.claim.id)) break;
          claims = [o.claim, ...claims];
          for (const c of o.claim.contributors) {
            balances[c.member_slug] = (balances[c.member_slug] ?? 0) - c.share;
          }
          break;
        case 'tickDelta':
          if (open) break; // counted by _tickAdjustments
          balances[o.member] = (balances[o.member] ?? 0) + o.points;
          break;
        case 'grant':
          if (inLedger(o, server.ledger_watermark)) break;
          balances[o.member] = (balances[o.member] ?? 0) + o.points;
          break;
        case 'addReward':
          if (!rewards.some((r) => r.id === o.reward.id)) rewards = [...rewards, { ...o.reward }];
          break;
        case 'editReward':
          rewards = rewards.map((r) => (r.id === o.id ? { ...r, ...o.fields } : r));
          break;
        case 'archiveReward':
          rewards = rewards.map((r) => (r.id === o.id ? { ...r, archived: true } : r));
          break;
        case 'settings':
          settings = o.settings;
          break;
      }
    }
    return { ...server, claims, balances, rewards, settings };
  }
}
