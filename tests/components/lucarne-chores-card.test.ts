import { describe, it, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { LucarneChoresCard } from '../../src/cards/lucarne-chores-card.js';
import type { HomeAssistant, MemberSummary, RenderableTask } from '../../src/shared/types.js';
import type { FamilyState } from '../../src/shared/family-subscription.js';
import { makeFakeHass } from '../setup/ha-mock.mjs';

await import('../../src/cards/lucarne-chores-card.js');

const GET_FAMILY_RESPONSE = {
  members: [
    {
      slug: 'anna',
      name: 'Anna',
      color: '#f5c89c',
      avatar: null,
      todo_entity_id: 'todo.anna',
      streak_counter_id: 'counter.anna_streak',
    },
    {
      slug: 'bob',
      name: 'Bob',
      color: '#b8e0d2',
      avatar: null,
      todo_entity_id: 'todo.bob',
      streak_counter_id: 'counter.bob_streak',
    },
  ],
  task_metadata: [],
  reset_time: '03:00',
  streak_check_time: '02:00',
  household_entity_id: 'todo.lucarne_household',
};

function makeFakeHassWithMembers() {
  const base = makeFakeHass();
  const conn = {
    ...base.connection,
    async sendMessagePromise(payload: Record<string, unknown>) {
      if (payload['type'] === 'lucarne_family/get_family') return GET_FAMILY_RESPONSE;
      // Rewards unavailable: the subscription then leaves `rewards` null.
      if (payload['type'] === 'lucarne_family/get_rewards') throw new Error('Unknown command');
      return { response: {} };
    },
  };
  return { ...base, connection: conn };
}

function makeFakeHassIntegrationMissing() {
  const base = makeFakeHass();
  const conn = {
    ...base.connection,
    async sendMessagePromise(payload: Record<string, unknown>) {
      if (payload['type'] === 'lucarne_family/get_family') throw new Error('Unknown command');
      return undefined;
    },
  };
  return { ...base, connection: conn };
}

async function makeCard(members: string[], hass = makeFakeHassWithMembers()): Promise<LucarneChoresCard> {
  const el = document.createElement('lucarne-chores-card') as LucarneChoresCard;
  el.setConfig({ type: 'custom:lucarne-chores-card', members });
  el.hass = hass as unknown as HomeAssistant;
  document.body.appendChild(el);
  await el.updateComplete;
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

function shadow(el: LucarneChoresCard, sel: string) {
  return el.shadowRoot?.querySelector(sel) ?? null;
}

afterEach(() => {
  document.querySelectorAll('lucarne-chores-card').forEach((el) => el.remove());
});

describe('lucarne-chores-card', () => {
  it('setConfig throws when members is not an array', () => {
    const el = document.createElement('lucarne-chores-card') as LucarneChoresCard;
    assert.throws(
      () => el.setConfig({ type: 'custom:lucarne-chores-card', members: 'bad' as unknown as string[] }),
      /members must be an array/,
    );
  });

  it('setConfig accepts empty members array without throwing', () => {
    const el = document.createElement('lucarne-chores-card') as LucarneChoresCard;
    assert.doesNotThrow(() => el.setConfig({ type: 'custom:lucarne-chores-card', members: [] }));
  });

  it('renders a member column for each configured member slug', async () => {
    const el = await makeCard(['anna', 'bob']);
    const cells = el.shadowRoot!.querySelectorAll('.member-cell');
    assert.equal(cells.length, 2, 'one cell per configured member');
  });

  it('renders only configured slugs — not all integration members', async () => {
    const el = await makeCard(['anna']);
    const cells = el.shadowRoot!.querySelectorAll('.member-cell');
    assert.equal(cells.length, 1, 'only anna column shown');
  });

  it('forwards hide_names to member columns', async () => {
    const el = document.createElement('lucarne-chores-card') as LucarneChoresCard;
    el.setConfig({ type: 'custom:lucarne-chores-card', members: ['anna'], hide_names: true });
    el.hass = makeFakeHassWithMembers() as unknown as HomeAssistant;
    document.body.appendChild(el);
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const col = el.shadowRoot!.querySelector('lucarne-member-column') as HTMLElement & { hideName: boolean };
    assert.ok(col, 'member column rendered');
    assert.equal(col.hideName, true, 'hide-name forwarded to column');
  });

  it('defaults hide_names to false (names shown)', async () => {
    const el = await makeCard(['anna']);
    const col = el.shadowRoot!.querySelector('lucarne-member-column') as HTMLElement & { hideName: boolean };
    assert.ok(col, 'member column rendered');
    assert.equal(col.hideName, false, 'names shown by default');
  });

  it('forwards a valid scroll-to-bucket to each column by default (auto-scroll on)', async () => {
    const el = await makeCard(['anna']);
    const col = el.shadowRoot!.querySelector('lucarne-member-column')!;
    const bucket = col.getAttribute('scroll-to-bucket');
    assert.ok(
      ['morning', 'afternoon', 'night'].includes(bucket ?? ''),
      `scroll-to-bucket is a valid time-of-day bucket (got ${bucket})`,
    );
  });

  it('forces the bucket the configured thresholds select', async () => {
    // night_start 00:00 → every local time is at/after night → always 'night'.
    const el = document.createElement('lucarne-chores-card') as LucarneChoresCard;
    el.setConfig({ type: 'custom:lucarne-chores-card', members: ['anna'], night_start: '00:00' });
    el.hass = makeFakeHassWithMembers() as unknown as HomeAssistant;
    document.body.appendChild(el);
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const col = el.shadowRoot!.querySelector('lucarne-member-column')!;
    assert.equal(col.getAttribute('scroll-to-bucket'), 'night');
  });

  it('passes an empty scroll-to-bucket when auto_scroll is disabled', async () => {
    const el = document.createElement('lucarne-chores-card') as LucarneChoresCard;
    el.setConfig({ type: 'custom:lucarne-chores-card', members: ['anna'], auto_scroll: false });
    el.hass = makeFakeHassWithMembers() as unknown as HomeAssistant;
    document.body.appendChild(el);
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const col = el.shadowRoot!.querySelector('lucarne-member-column')!;
    assert.equal(col.getAttribute('scroll-to-bucket'), '', 'auto-scroll off → empty bucket');
  });

  it('skips hidden_members but keeps the others', async () => {
    const el = document.createElement('lucarne-chores-card') as LucarneChoresCard;
    el.setConfig({ type: 'custom:lucarne-chores-card', members: ['anna', 'bob'], hidden_members: ['bob'] });
    el.hass = makeFakeHassWithMembers() as unknown as HomeAssistant;
    document.body.appendChild(el);
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const cells = el.shadowRoot!.querySelectorAll('.member-cell');
    assert.equal(cells.length, 1, 'only the non-hidden member renders');
  });

  it('renders integration error block when integration is not installed', async () => {
    const el = await makeCard(['anna'], makeFakeHassIntegrationMissing());
    const errorBlock = shadow(el, '.error-block');
    assert.ok(errorBlock, 'error block shown');
    assert.ok(
      errorBlock!.textContent!.toLowerCase().includes('lucarne family') ||
        errorBlock!.textContent!.toLowerCase().includes('not set up'),
      'error mentions integration',
    );
  });

  it('renders upgrade message text for old kids: config after hass is set', async () => {
    const el = document.createElement('lucarne-chores-card') as LucarneChoresCard;
    el.setConfig({
      type: 'custom:lucarne-chores-card',
      kids: [{ name: 'Alice', chores: [] }],
    } as unknown as Parameters<LucarneChoresCard['setConfig']>[0]);
    el.hass = makeFakeHassWithMembers() as unknown as HomeAssistant;
    document.body.appendChild(el);
    await el.updateComplete;

    const errorBlock = shadow(el, '.error-block');
    assert.ok(errorBlock, 'upgrade error block rendered');
    const text = errorBlock!.textContent!.toLowerCase();
    assert.ok(
      text.includes('upgraded') || text.includes('update your yaml') || text.includes('card upgraded'),
      'upgrade message displayed',
    );
  });

  it('shows loading state before family state arrives', async () => {
    // Use a hass whose get_family never resolves during the test
    const base = makeFakeHass();
    let resolveFamily!: (v: unknown) => void;
    const conn = {
      ...base.connection,
      sendMessagePromise(payload: Record<string, unknown>) {
        if (payload['type'] === 'lucarne_family/get_family') {
          return new Promise((r) => { resolveFamily = r; });
        }
        return Promise.resolve({ response: {} });
      },
    };
    const el = document.createElement('lucarne-chores-card') as LucarneChoresCard;
    el.setConfig({ type: 'custom:lucarne-chores-card', members: ['anna'] });
    el.hass = { ...base, connection: conn } as unknown as HomeAssistant;
    document.body.appendChild(el);
    await el.updateComplete;

    const loading = shadow(el, '.loading');
    assert.ok(loading, 'loading state shown before data arrives');

    // Resolve so teardown doesn't hang
    resolveFamily(GET_FAMILY_RESPONSE);
    el.remove();
  });

  it('members grid uses single-row flex with horizontal overflow scroll', async () => {
    const el = await makeCard(['anna', 'bob']);
    const grid = shadow(el, '.members-grid') as HTMLElement;
    assert.ok(grid, 'members-grid present');
    const styleText = (el.constructor as unknown as { styles: { cssText: string }[] | { cssText: string } }).styles;
    const allCss = Array.isArray(styleText)
      ? styleText.map((s) => s.cssText).join('\n')
      : styleText.cssText;
    // Outer grid should be flex row, not grid wrap, so members lay out in a single
    // row and overflow horizontally instead of wrapping to a new row.
    assert.match(allCss, /\.members-grid\s*\{[^}]*display:\s*flex/, 'grid uses flex');
    assert.match(
      allCss,
      /\.members-grid\s*\{[^}]*overflow-x:\s*auto/,
      'grid scrolls horizontally',
    );
    assert.match(
      allCss,
      /\.members-grid\s*\{[^}]*flex-wrap:\s*nowrap/,
      'grid does not wrap',
    );
  });

  it('card re-renders when _familyState is updated', async () => {
    const el = await makeCard(['anna']);
    const initial = el.shadowRoot!.querySelectorAll('.member-cell').length;
    assert.equal(initial, 1);

    // Directly update the reactive _familyState to simulate a live push
    const newState: FamilyState = {
      members: [
        { slug: 'anna', name: 'Anna', color: '#f5c89c', avatar: null, todo_entity_id: 'todo.anna', streak_counter_id: 'counter.anna_streak' },
        { slug: 'bob', name: 'Bob', color: '#b8e0d2', avatar: null, todo_entity_id: 'todo.bob', streak_counter_id: 'counter.bob_streak' },
      ],
      tasksByMember: new Map([['anna', []], ['bob', []]]),
      streakByMember: new Map([['anna', 3], ['bob', 1]]),
      taskMetadataByUid: new Map(),
      resetTime: '03:00',
      streakCheckTime: '02:00',
      integrationError: null,
    };
    (el as unknown as { _familyState: FamilyState })._familyState = newState;
    // Also update config to include bob
    el.setConfig({ type: 'custom:lucarne-chores-card', members: ['anna', 'bob'] });
    await el.updateComplete;

    const after = el.shadowRoot!.querySelectorAll('.member-cell').length;
    assert.equal(after, 2, 'card re-renders with updated family state');
  });

  function makeChore(status: RenderableTask['status'] = 'needs_action'): RenderableTask {
    return {
      uid: 'c-1',
      summary: 'Clean up',
      status,
      due: null,
      description: '',
      metadata: {
        item_uid: 'c-1',
        member_slug: 'anna',
        assignee_slug: '',
        type: 'chore',
        recurrence: '',
        icon: '',
        source: 'manual',
        time_of_day: 'anytime',
      },
    };
  }

  function makeRotatingTask(currentOwner = 'bob'): RenderableTask {
    return {
      uid: 'r-1',
      summary: 'Vacuum',
      status: 'needs_action',
      due: null,
      description: '',
      metadata: {
        item_uid: 'r-1',
        member_slug: 'household',
        assignee_slug: '',
        type: 'rotating',
        recurrence: '',
        icon: '',
        source: 'manual',
        time_of_day: 'anytime',
        rotation_owners: ['anna', 'bob'],
        current_owner: currentOwner,
      },
    };
  }

  function seedHouseholdRotating(el: LucarneChoresCard, task: RenderableTask) {
    const state: FamilyState = {
      members: [
        { slug: 'anna', name: 'Anna', color: '#f5c89c', avatar: null, todo_entity_id: 'todo.anna', streak_counter_id: 'counter.anna_streak' },
        { slug: 'bob', name: 'Bob', color: '#b8e0d2', avatar: null, todo_entity_id: 'todo.bob', streak_counter_id: 'counter.bob_streak' },
      ],
      tasksByMember: new Map([
        ['anna', []],
        ['bob', []],
        ['household', [task]],
      ]),
      streakByMember: new Map([['anna', 0], ['bob', 0]]),
      taskMetadataByUid: new Map(),
      resetTime: '03:00',
      streakCheckTime: '02:00',
      integrationError: null,
    };
    (el as unknown as { _familyState: FamilyState })._familyState = state;
  }

  function seedAnnaTask(el: LucarneChoresCard, task: RenderableTask) {
    const state: FamilyState = {
      members: [
        { slug: 'anna', name: 'Anna', color: '#f5c89c', avatar: null, todo_entity_id: 'todo.anna', streak_counter_id: 'counter.anna_streak' },
      ],
      tasksByMember: new Map([['anna', [task]]]),
      streakByMember: new Map([['anna', 0]]),
      taskMetadataByUid: new Map(),
      resetTime: '03:00',
      streakCheckTime: '02:00',
      integrationError: null,
    };
    (el as unknown as { _familyState: FamilyState })._familyState = state;
  }

  function annaTaskRow(el: LucarneChoresCard): (HTMLElement & { task: RenderableTask }) | null {
    const col = el.shadowRoot!.querySelector('lucarne-member-column');
    return (col?.shadowRoot?.querySelector('lucarne-task-row') ?? null) as
      | (HTMLElement & { task: RenderableTask })
      | null;
  }

  it('optimistically flips a toggled task before the server confirms', async () => {
    const el = await makeCard(['anna']);
    seedAnnaTask(el, makeChore('needs_action'));
    await el.updateComplete;

    const row = annaTaskRow(el);
    assert.ok(row, 'task row rendered');
    assert.equal(row!.task.status, 'needs_action', 'row starts incomplete');

    // Dispatch the toggle the way lucarne-task-row does; no family-state push follows.
    row!.dispatchEvent(
      new CustomEvent('task-toggle', { detail: { task: row!.task }, bubbles: true, composed: true }),
    );
    await el.updateComplete;

    const after = annaTaskRow(el);
    assert.equal(after!.task.status, 'completed', 'row flips immediately without a server refetch');

    const hass = el.hass as unknown as { calls: { callService: { domain: string; service: string }[] } };
    assert.ok(
      hass.calls.callService.some((c) => c.domain === 'todo' && c.service === 'update_item'),
      'todo.update_item was called',
    );
  });

  it('reverts the optimistic toggle when the service call fails', async () => {
    const base = makeFakeHassWithMembers();
    const hass = {
      ...base,
      async callService(): Promise<undefined> {
        throw new Error('service failed');
      },
    } as unknown as ReturnType<typeof makeFakeHassWithMembers>;
    const el = await makeCard(['anna'], hass);
    seedAnnaTask(el, makeChore('needs_action'));
    await el.updateComplete;

    const task = annaTaskRow(el)!.task;
    // Call the handler directly so the rejected promise is awaited and swallowed.
    await (el as unknown as { _handleTaskToggle(e: Event): Promise<void> })
      ._handleTaskToggle(new CustomEvent('task-toggle', { detail: { task } }))
      .catch(() => {});
    await el.updateComplete;

    assert.equal(annaTaskRow(el)!.task.status, 'needs_action', 'row reverts after failure');
  });

  it('drops the optimistic override when the task disappears (e.g. deleted at reset)', async () => {
    const el = await makeCard(['anna']);
    seedAnnaTask(el, makeChore('needs_action'));
    await el.updateComplete;

    const task = annaTaskRow(el)!.task;
    annaTaskRow(el)!.dispatchEvent(
      new CustomEvent('task-toggle', { detail: { task }, bubbles: true, composed: true }),
    );
    await el.updateComplete;

    const internals = el as unknown as {
      _optimistic: Map<string, RenderableTask['status']>;
      _onFamilyState: (s: FamilyState) => void;
    };
    assert.equal(internals._optimistic.size, 1, 'override recorded after toggle');

    // Simulate a push where the chore was deleted (no longer present).
    internals._onFamilyState({
      members: [
        { slug: 'anna', name: 'Anna', color: '#f5c89c', avatar: null, todo_entity_id: 'todo.anna', streak_counter_id: 'counter.anna_streak' },
      ],
      tasksByMember: new Map([['anna', []]]),
      streakByMember: new Map([['anna', 0]]),
      taskMetadataByUid: new Map(),
      resetTime: '03:00',
      streakCheckTime: '02:00',
      integrationError: null,
      rewards: null,
      rewardsFetchedAt: 0,
    });

    assert.equal(internals._optimistic.size, 0, 'override pruned for the vanished task');
  });

  it('rotating task with current_owner=bob renders in Bob column, not household', async () => {
    const el = await makeCard(['anna', 'bob']);
    seedHouseholdRotating(el, makeRotatingTask('bob'));
    await el.updateComplete;

    type ColEl = HTMLElement & { member: { slug: string }; tasks: RenderableTask[] };
    const cols = Array.from(el.shadowRoot!.querySelectorAll('lucarne-member-column')) as ColEl[];
    const bobCol = cols.find((c) => c.member.slug === 'bob');
    const annaCol = cols.find((c) => c.member.slug === 'anna');
    assert.ok(bobCol, 'bob column exists');
    assert.equal(bobCol!.tasks.length, 1, 'rotating task in bob column');
    assert.equal(bobCol!.tasks[0].uid, 'r-1', 'correct task uid');
    assert.equal(annaCol!.tasks.length, 0, 'anna column is empty');
  });

  it('when current_owner changes to anna, rotating task moves to anna column', async () => {
    const el = await makeCard(['anna', 'bob']);
    seedHouseholdRotating(el, makeRotatingTask('bob'));
    await el.updateComplete;

    // Simulate owner advancing to anna
    seedHouseholdRotating(el, makeRotatingTask('anna'));
    await el.updateComplete;

    type ColEl = HTMLElement & { member: { slug: string }; tasks: RenderableTask[] };
    const cols = Array.from(el.shadowRoot!.querySelectorAll('lucarne-member-column')) as ColEl[];
    const bobCol = cols.find((c) => c.member.slug === 'bob');
    const annaCol = cols.find((c) => c.member.slug === 'anna');
    assert.equal(annaCol!.tasks.length, 1, 'rotating task moved to anna column');
    assert.equal(annaCol!.tasks[0].uid, 'r-1');
    assert.equal(bobCol!.tasks.length, 0, 'bob column is now empty');
  });

  it('toggling a rotating task issues todo.update_item against todo.lucarne_household', async () => {
    const el = await makeCard(['bob']);
    seedHouseholdRotating(el, makeRotatingTask('bob'));
    await el.updateComplete;

    const col = el.shadowRoot!.querySelector('lucarne-member-column');
    const row = col?.shadowRoot?.querySelector('lucarne-task-row') as (HTMLElement & { task: RenderableTask }) | null;
    assert.ok(row, 'rotating task row found in bob column');

    row!.dispatchEvent(
      new CustomEvent('task-toggle', { detail: { task: row!.task }, bubbles: true, composed: true }),
    );
    await el.updateComplete;

    const hass = el.hass as unknown as { calls: { callService: { domain: string; service: string; payload: Record<string, string>; target: { entity_id: string } }[] } };
    const call = hass.calls.callService.find((c) => c.domain === 'todo' && c.service === 'update_item');
    assert.ok(call, 'todo.update_item called');
    assert.equal(call!.target.entity_id, 'todo.lucarne_household', 'routed to household entity');
  });

  // Regression for #68 (part 1): a card left open overnight kept showing the
  // previous day's "due today" window because nothing re-rendered at midnight.
  it('refreshes the due-today window when the local day rolls over', async () => {
    const el = await makeCard(['anna']);
    // connectedCallback armed a real midnight timer; cancel it with the real
    // clearTimeout *before* faking timers, otherwise the fake clearTimeout can't
    // cancel a real handle and the timer leaks (keeping the process alive).
    const internals = el as unknown as {
      _midnightTimer?: ReturnType<typeof setTimeout>;
      _scheduleMidnightRefresh(): void;
    };
    clearTimeout(internals._midnightTimer);
    internals._midnightTimer = undefined;
    try {
      // Freeze the clock at 23:30 and arm the midnight timer under the fake clock.
      mock.timers.enable({ apis: ['Date', 'setTimeout'] });
      mock.timers.setTime(new Date(2026, 5, 8, 23, 30, 0, 0).getTime());

      // A chore due tomorrow (2026-06-09) — outside today's window at 23:30.
      const tomorrowChore: RenderableTask = {
        ...makeChore('needs_action'),
        uid: 'c-rollover',
        summary: 'Tomorrow chore',
        due: '2026-06-09',
        metadata: { ...makeChore().metadata, item_uid: 'c-rollover' },
      };
      seedAnnaTask(el, tomorrowChore);
      internals._scheduleMidnightRefresh();
      await el.updateComplete;

      assert.equal(annaTaskRow(el), null, 'next-day chore hidden before midnight');

      // Cross midnight: the timer fires, requestUpdate re-renders with a fresh now.
      mock.timers.tick(31 * 60 * 1000);
      await el.updateComplete;

      const row = annaTaskRow(el);
      assert.ok(row, 'next-day chore appears after the day rolls over');
      assert.equal(row!.task.uid, 'c-rollover');
    } finally {
      mock.timers.reset();
    }
  });

  // --- Routine visibility honors the RRULE: a routine is only active on days
  // its recurrence fires (mirrors family-ready-pill + the streak engine).
  // Previously every routine rendered every day regardless of recurrence, so a
  // completed biweekly household routine lingered crossed-out on off-days. ---

  function makeRoutine(
    recurrence: string,
    status: RenderableTask['status'] = 'needs_action',
  ): RenderableTask {
    return {
      uid: 'rt-1',
      summary: 'Take out Ridwell',
      status,
      due: null,
      description: '',
      metadata: {
        item_uid: 'rt-1',
        member_slug: 'anna',
        assignee_slug: '',
        type: 'routine',
        recurrence,
        icon: '',
        source: 'manual',
        time_of_day: 'anytime',
      },
    };
  }

  /** Freeze the clock at `when`, cancelling the real lifecycle timers first so the
   *  fake clearTimeout can't leak a real handle (see the rollover test). */
  function freezeClock(el: LucarneChoresCard, when: Date) {
    const internals = el as unknown as {
      _midnightTimer?: ReturnType<typeof setTimeout>;
      _scrollTimer?: ReturnType<typeof setTimeout>;
    };
    clearTimeout(internals._midnightTimer);
    internals._midnightTimer = undefined;
    clearTimeout(internals._scrollTimer);
    internals._scrollTimer = undefined;
    mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    mock.timers.setTime(when.getTime());
  }

  it('hides a routine on a day its RRULE does not fire', async () => {
    const el = await makeCard(['anna']);
    try {
      // Thursday 2026-06-11 — a weekly-Wednesday routine is not due.
      freezeClock(el, new Date(2026, 5, 11, 9, 0, 0, 0));
      seedAnnaTask(el, makeRoutine('FREQ=WEEKLY;BYDAY=WE', 'completed'));
      await el.updateComplete;
      assert.equal(annaTaskRow(el), null, 'off-day routine hidden regardless of status');
    } finally {
      mock.timers.reset();
    }
  });

  it('shows a routine on a day its RRULE fires', async () => {
    const el = await makeCard(['anna']);
    try {
      // Wednesday 2026-06-10 — a weekly-Wednesday routine is due.
      freezeClock(el, new Date(2026, 5, 10, 9, 0, 0, 0));
      seedAnnaTask(el, makeRoutine('FREQ=WEEKLY;BYDAY=WE', 'needs_action'));
      await el.updateComplete;
      const row = annaTaskRow(el);
      assert.ok(row, 'due-day routine rendered');
      assert.equal(row!.task.uid, 'rt-1');
    } finally {
      mock.timers.reset();
    }
  });

  // #133: an off-day routine had no way back into the editor short of waiting
  // for the day it fires, so it could not be edited or deleted from the card.
  describe('not due today', () => {
    type ColEl = HTMLElement & { notTodayTasks: RenderableTask[] };
    const annaCol = (el: LucarneChoresCard) =>
      el.shadowRoot!.querySelector('lucarne-member-column') as ColEl;

    it('hands an off-day routine to the column\'s not-today list', async () => {
      const el = await makeCard(['anna']);
      try {
        freezeClock(el, new Date(2026, 5, 11, 9, 0, 0, 0)); // Thursday
        seedAnnaTask(el, makeRoutine('FREQ=WEEKLY;BYDAY=WE', 'needs_action'));
        await el.updateComplete;
        assert.deepEqual(annaCol(el).notTodayTasks.map((t) => t.uid), ['rt-1']);
      } finally {
        mock.timers.reset();
      }
    });

    it('keeps a due routine and an unscheduled one out of it', async () => {
      const el = await makeCard(['anna']);
      try {
        freezeClock(el, new Date(2026, 5, 10, 9, 0, 0, 0)); // Wednesday
        seedAnnaTask(el, makeRoutine('FREQ=WEEKLY;BYDAY=WE', 'needs_action'));
        await el.updateComplete;
        assert.deepEqual(annaCol(el).notTodayTasks, []);
        seedAnnaTask(el, makeRoutine('', 'needs_action'));
        await el.updateComplete;
        assert.deepEqual(annaCol(el).notTodayTasks, []);
      } finally {
        mock.timers.reset();
      }
    });

    it('leaves it out when routines are hidden', async () => {
      const el = await makeCard(['anna']);
      try {
        el.setConfig({ type: 'custom:lucarne-chores-card', members: ['anna'], show_routines: false });
        freezeClock(el, new Date(2026, 5, 11, 9, 0, 0, 0));
        seedAnnaTask(el, makeRoutine('FREQ=WEEKLY;BYDAY=WE', 'needs_action'));
        await el.updateComplete;
        assert.deepEqual(annaCol(el).notTodayTasks, []);
      } finally {
        mock.timers.reset();
      }
    });

    it('task-edit opens the editor on that routine', async () => {
      const el = await makeCard(['anna']);
      try {
        freezeClock(el, new Date(2026, 5, 11, 9, 0, 0, 0));
        seedAnnaTask(el, makeRoutine('FREQ=WEEKLY;BYDAY=WE', 'needs_action'));
        await el.updateComplete;
        const task = annaCol(el).notTodayTasks[0];
        annaCol(el).dispatchEvent(new CustomEvent('task-edit', { detail: { task }, bubbles: true, composed: true }));
        await el.updateComplete;
        const popover = el.shadowRoot!.querySelector('lucarne-edit-task-popover') as HTMLElement & { task: RenderableTask };
        assert.equal(popover?.task.uid, 'rt-1');
      } finally {
        mock.timers.reset();
      }
    });
  });

  it('always shows a routine with no recurrence (unscheduled)', async () => {
    const el = await makeCard(['anna']);
    try {
      // Thursday 2026-06-11 — an empty-recurrence routine has no schedule and
      // keeps the legacy "every day" behavior so it is never hidden.
      freezeClock(el, new Date(2026, 5, 11, 9, 0, 0, 0));
      seedAnnaTask(el, makeRoutine('', 'needs_action'));
      await el.updateComplete;
      assert.ok(annaTaskRow(el), 'unscheduled routine stays visible');
    } finally {
      mock.timers.reset();
    }
  });

  it('always shows a routine whose RRULE is valid server-side but unparseable here', async () => {
    const el = await makeCard(['anna']);
    try {
      // BYDAY=5MO is accepted by recurrence.py (is_valid_rrule) but parses to
      // mode 'unknown' in the card (the JS parser caps MONTHLY-NTH at
      // {1,2,3,4,-1}). The card can't place it on the calendar, so it must stay
      // visible rather than vanish permanently. Thursday 2026-06-11.
      freezeClock(el, new Date(2026, 5, 11, 9, 0, 0, 0));
      seedAnnaTask(el, makeRoutine('FREQ=MONTHLY;BYDAY=5MO', 'needs_action'));
      await el.updateComplete;
      assert.ok(annaTaskRow(el), 'unparseable-but-valid routine stays visible');
    } finally {
      mock.timers.reset();
    }
  });

  // --- Optimistic add (the family-state subscription is too slow to feel live
  // on some clients — e.g. iPad Safari — so a successful add injects the new
  // task immediately, then reconciles once the real task arrives). ---

  function dispatchTaskAdded(el: LucarneChoresCard, tasks: RenderableTask[]) {
    (el as unknown as { _handleTaskAdded(e: Event): void })._handleTaskAdded(
      new CustomEvent('task-added', { detail: { tasks } }),
    );
  }

  it('optimistically renders a freshly-added task before any family-state push', async () => {
    const el = await makeCard(['anna']);
    assert.equal(annaTaskRow(el), null, 'anna column starts empty');

    const provisional: RenderableTask = {
      ...makeChore('needs_action'),
      uid: 'new-1',
      summary: 'Feed the cat',
      metadata: { ...makeChore().metadata, item_uid: 'new-1' },
    };
    dispatchTaskAdded(el, [provisional]);
    await el.updateComplete;

    const row = annaTaskRow(el);
    assert.ok(row, 'optimistic task rendered immediately');
    assert.equal(row!.task.uid, 'new-1');
  });

  it('drops the optimistic add (no duplicate) once the real task with the same uid arrives', async () => {
    const el = await makeCard(['anna']);
    const internals = el as unknown as {
      _optimisticAdds: Map<string, RenderableTask>;
      _onFamilyState: (s: FamilyState) => void;
    };

    const provisional: RenderableTask = {
      ...makeChore('needs_action'),
      uid: 'new-1',
      metadata: { ...makeChore().metadata, item_uid: 'new-1' },
    };
    dispatchTaskAdded(el, [provisional]);
    await el.updateComplete;
    assert.equal(internals._optimisticAdds.size, 1, 'optimistic add recorded');

    // Family state now carries the real task with the same uid.
    internals._onFamilyState({
      members: [
        { slug: 'anna', name: 'Anna', color: '#f5c89c', avatar: null, todo_entity_id: 'todo.anna', streak_counter_id: 'counter.anna_streak' },
      ],
      tasksByMember: new Map([['anna', [provisional]]]),
      streakByMember: new Map([['anna', 0]]),
      taskMetadataByUid: new Map(),
      resetTime: '03:00',
      streakCheckTime: '02:00',
      integrationError: null,
      rewards: null,
      rewardsFetchedAt: 0,
    });
    await el.updateComplete;

    assert.equal(internals._optimisticAdds.size, 0, 'optimistic add reconciled away');
    const col = el.shadowRoot!.querySelector('lucarne-member-column');
    const rows = col?.shadowRoot?.querySelectorAll('lucarne-task-row') ?? [];
    assert.equal(rows.length, 1, 'exactly one row — no duplicate');
  });

  it('ignores a task-added event carrying no tasks', async () => {
    const el = await makeCard(['anna']);
    const internals = el as unknown as { _optimisticAdds: Map<string, RenderableTask> };
    dispatchTaskAdded(el, []);
    await el.updateComplete;
    assert.equal(internals._optimisticAdds.size, 0, 'no optimistic add recorded');
    assert.equal(annaTaskRow(el), null, 'no phantom row rendered');
  });

  it('optimistically renders a rotating add in the current_owner column', async () => {
    const el = await makeCard(['anna', 'bob']);
    const provisional: RenderableTask = {
      ...makeRotatingTask('bob'),
      uid: 'new-rot',
      metadata: { ...makeRotatingTask('bob').metadata, item_uid: 'new-rot' },
    };
    dispatchTaskAdded(el, [provisional]);
    await el.updateComplete;

    type ColEl = HTMLElement & { member: { slug: string }; tasks: RenderableTask[] };
    const cols = Array.from(el.shadowRoot!.querySelectorAll('lucarne-member-column')) as ColEl[];
    const bobCol = cols.find((c) => c.member.slug === 'bob');
    const annaCol = cols.find((c) => c.member.slug === 'anna');
    assert.equal(bobCol!.tasks.length, 1, 'rotating add in bob (current_owner) column');
    assert.equal(bobCol!.tasks[0].uid, 'new-rot');
    assert.equal(annaCol!.tasks.length, 0, 'not in the non-owner column');
  });

  it('drops an unreconciled optimistic add after the backstop timeout', async () => {
    const el = await makeCard(['anna']);
    const internals = el as unknown as {
      _midnightTimer?: ReturnType<typeof setTimeout>;
      _scrollTimer?: ReturnType<typeof setTimeout>;
      _optimisticAdds: Map<string, RenderableTask>;
    };
    // Cancel the real connectedCallback timers before faking the clock (see the
    // midnight-rollover test for why this must use the real clearTimeout).
    clearTimeout(internals._midnightTimer);
    internals._midnightTimer = undefined;
    clearTimeout(internals._scrollTimer);
    internals._scrollTimer = undefined;
    try {
      mock.timers.enable({ apis: ['setTimeout'] });
      const provisional: RenderableTask = {
        ...makeChore('needs_action'),
        uid: 'ghost-1',
        metadata: { ...makeChore().metadata, item_uid: 'ghost-1' },
      };
      dispatchTaskAdded(el, [provisional]);
      await el.updateComplete;
      assert.equal(internals._optimisticAdds.size, 1, 'optimistic add present');

      // No reconciling push ever arrives; the backstop clears it after the TTL.
      mock.timers.tick(10_000);
      await el.updateComplete;
      assert.equal(internals._optimisticAdds.size, 0, 'ghost add cleared by backstop');
    } finally {
      mock.timers.reset();
    }
  });

  // --- Optimistic delete (tombstones). A successful delete hides the row
  // immediately; the row otherwise lingers until the slow state push arrives,
  // and a re-tap deletes an already-gone uid (backend raises). ---

  function dispatchTaskDeleted(el: LucarneChoresCard, uid: string) {
    (el as unknown as { _handleTaskDeleted(e: Event): void })._handleTaskDeleted(
      new CustomEvent('task-deleted', { detail: { uid } }),
    );
  }

  it('optimistically hides a deleted task before any family-state push', async () => {
    const el = await makeCard(['anna']);
    seedAnnaTask(el, makeChore('needs_action'));
    await el.updateComplete;
    assert.ok(annaTaskRow(el), 'task row rendered before delete');

    dispatchTaskDeleted(el, 'c-1');
    await el.updateComplete;

    assert.equal(annaTaskRow(el), null, 'row hidden immediately after delete');
    const internals = el as unknown as { _deletedUids: Set<string> };
    assert.ok(internals._deletedUids.has('c-1'), 'tombstone recorded');
  });

  it('keeps the row hidden while the server still returns the task (delete pending)', async () => {
    const el = await makeCard(['anna']);
    const internals = el as unknown as {
      _deletedUids: Set<string>;
      _onFamilyState: (s: FamilyState) => void;
    };
    seedAnnaTask(el, makeChore('needs_action'));
    await el.updateComplete;
    dispatchTaskDeleted(el, 'c-1');
    await el.updateComplete;

    // A push arrives that still carries the task (the delete hasn't propagated).
    internals._onFamilyState({
      members: [
        { slug: 'anna', name: 'Anna', color: '#f5c89c', avatar: null, todo_entity_id: 'todo.anna', streak_counter_id: 'counter.anna_streak' },
      ],
      tasksByMember: new Map([['anna', [makeChore('needs_action')]]]),
      streakByMember: new Map([['anna', 0]]),
      taskMetadataByUid: new Map(),
      resetTime: '03:00',
      streakCheckTime: '02:00',
      integrationError: null,
      rewards: null,
      rewardsFetchedAt: 0,
    });
    await el.updateComplete;

    assert.ok(internals._deletedUids.has('c-1'), 'tombstone kept while task still present');
    assert.equal(annaTaskRow(el), null, 'row stays hidden');
  });

  it('prunes the tombstone once the server stops returning the task (delete confirmed)', async () => {
    const el = await makeCard(['anna']);
    const internals = el as unknown as {
      _deletedUids: Set<string>;
      _onFamilyState: (s: FamilyState) => void;
    };
    seedAnnaTask(el, makeChore('needs_action'));
    await el.updateComplete;
    dispatchTaskDeleted(el, 'c-1');
    await el.updateComplete;
    assert.ok(internals._deletedUids.has('c-1'), 'tombstone present');

    // The delete propagated: the task is gone from the pushed state.
    internals._onFamilyState({
      members: [
        { slug: 'anna', name: 'Anna', color: '#f5c89c', avatar: null, todo_entity_id: 'todo.anna', streak_counter_id: 'counter.anna_streak' },
      ],
      tasksByMember: new Map([['anna', []]]),
      streakByMember: new Map([['anna', 0]]),
      taskMetadataByUid: new Map(),
      resetTime: '03:00',
      streakCheckTime: '02:00',
      integrationError: null,
      rewards: null,
      rewardsFetchedAt: 0,
    });
    await el.updateComplete;

    assert.equal(internals._deletedUids.size, 0, 'tombstone pruned after confirmation');
    assert.equal(annaTaskRow(el), null, 'row remains gone');
  });

  it('ignores a task-deleted event with no uid', async () => {
    const el = await makeCard(['anna']);
    const internals = el as unknown as { _deletedUids: Set<string> };
    dispatchTaskDeleted(el, '');
    await el.updateComplete;
    assert.equal(internals._deletedUids.size, 0, 'no tombstone recorded');
  });

  // --- Optimistic edit. A successful save in the edit popover renders the
  // post-edit task immediately; otherwise the row shows stale summary/icon/etc
  // until the slow state push arrives. ---

  function dispatchTaskUpdated(el: LucarneChoresCard, task: RenderableTask) {
    (el as unknown as { _handleTaskUpdated(e: Event): void })._handleTaskUpdated(
      new CustomEvent('task-updated', { detail: { task } }),
    );
  }

  it('optimistically renders an edited task before any family-state push', async () => {
    const el = await makeCard(['anna']);
    seedAnnaTask(el, makeChore('needs_action'));
    await el.updateComplete;
    assert.equal(annaTaskRow(el)!.task.summary, 'Clean up', 'original summary');

    const edited: RenderableTask = {
      ...makeChore('needs_action'),
      summary: 'Clean up the playroom',
      metadata: { ...makeChore().metadata, icon: '🧸' },
    };
    dispatchTaskUpdated(el, edited);
    await el.updateComplete;

    const row = annaTaskRow(el);
    assert.equal(row!.task.summary, 'Clean up the playroom', 'edited summary shown immediately');
    assert.equal(row!.task.metadata.icon, '🧸', 'edited icon shown immediately');
    const internals = el as unknown as { _optimisticEdits: Map<string, RenderableTask> };
    assert.ok(internals._optimisticEdits.has('c-1'), 'edit override recorded');
  });

  it('drops the edit override once the pushed task reflects the saved values', async () => {
    const el = await makeCard(['anna']);
    const internals = el as unknown as {
      _optimisticEdits: Map<string, RenderableTask>;
      _onFamilyState: (s: FamilyState) => void;
    };
    seedAnnaTask(el, makeChore('needs_action'));
    await el.updateComplete;

    const edited: RenderableTask = {
      ...makeChore('needs_action'),
      summary: 'Clean up the playroom',
      metadata: { ...makeChore().metadata, icon: '🧸' },
    };
    dispatchTaskUpdated(el, edited);
    await el.updateComplete;
    assert.equal(internals._optimisticEdits.size, 1, 'override present');

    // Push carries the saved values → override retired.
    internals._onFamilyState({
      members: [
        { slug: 'anna', name: 'Anna', color: '#f5c89c', avatar: null, todo_entity_id: 'todo.anna', streak_counter_id: 'counter.anna_streak' },
      ],
      tasksByMember: new Map([['anna', [edited]]]),
      streakByMember: new Map([['anna', 0]]),
      taskMetadataByUid: new Map(),
      resetTime: '03:00',
      streakCheckTime: '02:00',
      integrationError: null,
      rewards: null,
      rewardsFetchedAt: 0,
    });
    await el.updateComplete;

    assert.equal(internals._optimisticEdits.size, 0, 'override cleared once server matches');
    assert.equal(annaTaskRow(el)!.task.summary, 'Clean up the playroom', 'edited value persists from real data');
  });

  it('keeps the edit override while the pushed task still has stale values', async () => {
    const el = await makeCard(['anna']);
    const internals = el as unknown as {
      _optimisticEdits: Map<string, RenderableTask>;
      _onFamilyState: (s: FamilyState) => void;
    };
    seedAnnaTask(el, makeChore('needs_action'));
    await el.updateComplete;

    const edited: RenderableTask = {
      ...makeChore('needs_action'),
      summary: 'Clean up the playroom',
      metadata: { ...makeChore().metadata, icon: '🧸' },
    };
    dispatchTaskUpdated(el, edited);
    await el.updateComplete;

    // Stale push (edit not propagated yet) → override kept, edited value still shown.
    internals._onFamilyState({
      members: [
        { slug: 'anna', name: 'Anna', color: '#f5c89c', avatar: null, todo_entity_id: 'todo.anna', streak_counter_id: 'counter.anna_streak' },
      ],
      tasksByMember: new Map([['anna', [makeChore('needs_action')]]]),
      streakByMember: new Map([['anna', 0]]),
      taskMetadataByUid: new Map(),
      resetTime: '03:00',
      streakCheckTime: '02:00',
      integrationError: null,
      rewards: null,
      rewardsFetchedAt: 0,
    });
    await el.updateComplete;

    assert.ok(internals._optimisticEdits.has('c-1'), 'override kept while server is stale');
    assert.equal(annaTaskRow(el)!.task.summary, 'Clean up the playroom', 'edited value still shown');
  });

  it('an optimistic edit that changes only points is kept until a push carries the new points', async () => {
    const el = await makeCard(['anna']);
    const internals = el as unknown as {
      _optimisticEdits: Map<string, RenderableTask>;
      _onFamilyState: (s: FamilyState) => void;
    };
    seedAnnaTask(el, makeChore('needs_action'));
    await el.updateComplete;

    const edited: RenderableTask = {
      ...makeChore('needs_action'),
      metadata: { ...makeChore().metadata, points: 7 },
    };
    dispatchTaskUpdated(el, edited);
    const push = (task: RenderableTask) =>
      internals._onFamilyState({
        members: [
          { slug: 'anna', name: 'Anna', color: '#f5c89c', avatar: null, todo_entity_id: 'todo.anna', streak_counter_id: 'counter.anna_streak' },
        ],
        tasksByMember: new Map([['anna', [task]]]),
        streakByMember: new Map([['anna', 0]]),
        taskMetadataByUid: new Map(),
        resetTime: '03:00',
        streakCheckTime: '02:00',
        integrationError: null,
        rewards: null,
        rewardsFetchedAt: 0,
      });

    push({ ...makeChore('needs_action'), metadata: { ...makeChore().metadata, points: 0 } });
    assert.ok(internals._optimisticEdits.has('c-1'), 'kept while the push still has the old points');
    push(edited);
    assert.equal(internals._optimisticEdits.size, 0, 'dropped once the push carries the new points');
  });

  it('opts in to rewards and passes is_admin to the add-task popover', async () => {
    const base = makeFakeHass();
    const sent: string[] = [];
    const hass = {
      ...base,
      connection: {
        ...base.connection,
        async sendMessagePromise(payload: Record<string, unknown>) {
          sent.push(String(payload['type']));
          if (payload['type'] === 'lucarne_family/get_family') return GET_FAMILY_RESPONSE;
          if (payload['type'] === 'lucarne_family/get_rewards') {
            return {
              is_admin: true,
              balances: {},
              rewards: [],
              claims: [],
              settings: { streak_daily_bonus: 0, streak_milestones: [] },
            };
          }
          return { response: {} };
        },
      },
    };
    const el = await makeCard(['anna'], hass as unknown as Parameters<typeof makeCard>[1]);
    assert.ok(sent.includes('lucarne_family/get_rewards'), 'card asks for rewards');
    (el as unknown as { _addTaskMember: MemberSummary })._addTaskMember = {
      slug: 'anna', name: 'Anna', color: '#f5c89c', avatar: null,
      todo_entity_id: 'todo.anna', streak_counter_id: 'counter.anna_streak',
    };
    await el.updateComplete;
    const popover = shadow(el, 'lucarne-add-task-popover') as HTMLElement & { isAdmin: boolean };
    await (popover as unknown as { updateComplete: Promise<void> }).updateComplete;
    assert.equal(popover.isAdmin, true);
    assert.ok(popover.shadowRoot!.querySelector('#at-points'), 'Points field renders');
  });

  it('drops an unreconciled optimistic edit after the backstop timeout', async () => {
    const el = await makeCard(['anna']);
    const internals = el as unknown as {
      _midnightTimer?: ReturnType<typeof setTimeout>;
      _scrollTimer?: ReturnType<typeof setTimeout>;
      _optimisticEdits: Map<string, RenderableTask>;
    };
    seedAnnaTask(el, makeChore('needs_action'));
    await el.updateComplete;
    clearTimeout(internals._midnightTimer);
    internals._midnightTimer = undefined;
    clearTimeout(internals._scrollTimer);
    internals._scrollTimer = undefined;
    try {
      mock.timers.enable({ apis: ['setTimeout'] });
      dispatchTaskUpdated(el, {
        ...makeChore('needs_action'),
        summary: 'Never reconciles',
      });
      await el.updateComplete;
      assert.equal(internals._optimisticEdits.size, 1, 'edit override present');

      mock.timers.tick(30_000);
      await el.updateComplete;
      assert.equal(internals._optimisticEdits.size, 0, 'edit override cleared by backstop');
    } finally {
      mock.timers.reset();
    }
  });

  // --- Stale completions. The daily reset deletes a completed chore and flips a
  // completed routine back, but it skips any item with no task_metadata row (it
  // must not delete todo items Lucarne does not own). Those used to stay crossed
  // out on the card forever — and since buildRenderableTasks synthesizes
  // chore/anytime for them, they all piled up in the Anytime bucket. ---

  /** First rendered row of the first column — same lookup as annaTaskRow, named
   *  for the cases below where the single configured column is not Anna's. */
  const firstTaskRow = annaTaskRow;

  /** Freeze at 09:00 on 2026-08-30; seeded state uses reset_time '03:00'. */
  const MORNING = new Date(2026, 7, 30, 9, 0, 0, 0);
  const BEFORE_RESET = new Date(2026, 7, 29, 20, 0, 0, 0).toISOString();
  const AFTER_RESET = new Date(2026, 7, 30, 7, 0, 0, 0).toISOString();

  it('hides a completed chore left over from a previous day', async () => {
    const el = await makeCard(['anna']);
    try {
      freezeClock(el, MORNING);
      seedAnnaTask(el, { ...makeChore('completed'), completed: BEFORE_RESET });
      await el.updateComplete;
      assert.equal(annaTaskRow(el)?.task.uid, undefined, 'completion predating the reset boundary is gone');
    } finally {
      mock.timers.reset();
    }
  });

  it('keeps a completed chore that was ticked off since the last reset', async () => {
    const el = await makeCard(['anna']);
    try {
      freezeClock(el, MORNING);
      seedAnnaTask(el, { ...makeChore('completed'), completed: AFTER_RESET });
      await el.updateComplete;
      const row = annaTaskRow(el);
      assert.ok(row, 'today\'s completion still renders crossed out');
      assert.equal(row!.task.status, 'completed');
    } finally {
      mock.timers.reset();
    }
  });

  it('keeps a completed chore whose completion HA never stamped', async () => {
    // No timestamp means the card cannot date it. Hiding it would make a fresh
    // tap vanish on any backend that omits TodoItem.completed.
    const el = await makeCard(['anna']);
    try {
      freezeClock(el, MORNING);
      seedAnnaTask(el, makeChore('completed'));
      await el.updateComplete;
      assert.ok(annaTaskRow(el), 'undatable completion is never hidden');
    } finally {
      mock.timers.reset();
    }
  });

  it('hides a stale completed chore even when its due date is in the past', async () => {
    // The chore branch only ever gated on `due <= endOfToday`, so a completed
    // task due last week passed the filter indefinitely.
    const el = await makeCard(['anna']);
    try {
      freezeClock(el, MORNING);
      seedAnnaTask(el, {
        ...makeChore('completed'),
        due: '2026-08-26',
        completed: BEFORE_RESET,
      });
      await el.updateComplete;
      assert.equal(annaTaskRow(el)?.task.uid, undefined, 'past-due stale completion hidden');
    } finally {
      mock.timers.reset();
    }
  });

  it('keeps a stale completed rotating task — the reset restores it, not deletes it', async () => {
    // Reaching "completed with a stale timestamp" as a rotating task means the daily
    // reset never ran (HA down across reset_time; there is no startup catch-up). The
    // reset would have flipped it back to needs_action, so hiding it would remove a
    // task that is about to be due again with no way to reach it from the card.
    const el = await makeCard(['bob']);
    try {
      freezeClock(el, MORNING);
      seedHouseholdRotating(el, {
        ...makeRotatingTask('bob'),
        status: 'completed',
        completed: BEFORE_RESET,
      });
      el.requestUpdate();
      await el.updateComplete;
      assert.equal(firstTaskRow(el)?.task.uid, 'r-1', 'stale rotating completion still rendered');
    } finally {
      mock.timers.reset();
    }
  });

  it('keeps a stale completed routine — the reset flips it back rather than deleting it', async () => {
    const el = await makeCard(['anna']);
    try {
      freezeClock(el, MORNING);
      seedAnnaTask(el, {
        ...makeRoutine('FREQ=DAILY', 'completed'),
        completed: BEFORE_RESET,
      });
      await el.updateComplete;
      assert.equal(annaTaskRow(el)?.task.uid, 'rt-1', 'stale routine completion still rendered');
    } finally {
      mock.timers.reset();
    }
  });

  it('never filters a just-tapped task by a timestamp the gate should not see', async () => {
    // The gate runs on the SERVER's task, before applyOptimistic. To prove that
    // ordering the fixture has to be one the gate would reject if it ran after:
    // needs_action, but still carrying a stale `completed`. That pairing is
    // synthetic — ical clears `completed` on the flip back to needs_action — and is
    // the only way to make the assertion discriminating rather than vacuous.
    const el = await makeCard(['anna']);
    try {
      freezeClock(el, MORNING);
      seedAnnaTask(el, { ...makeChore('needs_action'), completed: BEFORE_RESET });
      await el.updateComplete;
      (el as unknown as { _optimistic: Map<string, RenderableTask['status']> })._optimistic =
        new Map([['c-1', 'completed']]);
      el.requestUpdate();
      await el.updateComplete;
      const row = annaTaskRow(el);
      assert.equal(row?.task.uid, 'c-1', 'optimistically completed row still rendered');
      assert.equal(row!.task.status, 'completed');
    } finally {
      mock.timers.reset();
    }
  });

  it('treats a completion within the clock-skew grace as fresh', async () => {
    // `completed` is stamped by HA, `now` is the browser's clock. A tap seconds
    // after the boundary on a browser running ahead would otherwise be stamped
    // just below it and vanish immediately.
    const el = await makeCard(['anna']);
    try {
      const justAfterReset = new Date(2026, 7, 30, 3, 0, 5, 0); // reset_time is 03:00
      freezeClock(el, justAfterReset);
      const stampedEarly = new Date(2026, 7, 30, 2, 59, 55, 0).toISOString();
      seedAnnaTask(el, { ...makeChore('completed'), completed: stampedEarly });
      await el.updateComplete;
      assert.equal(annaTaskRow(el)?.task.uid, 'c-1', 'near-boundary completion kept');
    } finally {
      mock.timers.reset();
    }
  });

  it('arms the day-boundary timer on the reset time, not just midnight', async () => {
    const el = await makeCard(['anna']);
    const internals = el as unknown as {
      _midnightTimer?: ReturnType<typeof setTimeout>;
      _scrollTimer?: ReturnType<typeof setTimeout>;
      _familyState: FamilyState | null;
    };
    clearTimeout(internals._midnightTimer);
    internals._midnightTimer = undefined;
    clearTimeout(internals._scrollTimer);
    internals._scrollTimer = undefined;
    try {
      mock.timers.enable({ apis: ['Date', 'setTimeout'] });
      mock.timers.setTime(new Date(2026, 7, 30, 9, 0, 0, 0).getTime());
      seedAnnaTask(el, makeChore('needs_action')); // seeds resetTime '03:00'

      const renders: number[] = [];
      const origUpdate = el.requestUpdate.bind(el);
      el.requestUpdate = (...args: unknown[]) => {
        renders.push(Date.now());
        return (origUpdate as (...a: unknown[]) => unknown)(...args);
      };

      (el as unknown as { _scheduleMidnightRefresh(): void })._scheduleMidnightRefresh();
      // 09:00 → the next boundary is 03:00 tomorrow (18h), not midnight (15h).
      mock.timers.tick(15 * 60 * 60 * 1000);
      assert.equal(renders.length, 1, 'woke at midnight');
      mock.timers.tick(3 * 60 * 60 * 1000);
      assert.equal(renders.length, 2, 'woke again at the 03:00 reset boundary');
    } finally {
      mock.timers.reset();
    }
  });

  it('re-arms the day-boundary timer on the NEW reset time when it changes', async () => {
    const el = await makeCard(['anna']);
    const internals = el as unknown as {
      _midnightTimer?: ReturnType<typeof setTimeout>;
      _scrollTimer?: ReturnType<typeof setTimeout>;
      _onFamilyState(state: FamilyState): void;
    };
    seedAnnaTask(el, makeChore('needs_action'));
    clearTimeout(internals._midnightTimer);
    internals._midnightTimer = undefined;
    clearTimeout(internals._scrollTimer);
    internals._scrollTimer = undefined;
    try {
      mock.timers.enable({ apis: ['Date', 'setTimeout'] });
      mock.timers.setTime(new Date(2026, 7, 30, 9, 0, 0, 0).getTime());

      const renders: number[] = [];
      const origUpdate = el.requestUpdate.bind(el);
      el.requestUpdate = (...args: unknown[]) => {
        renders.push(Date.now());
        return (origUpdate as (...a: unknown[]) => unknown)(...args);
      };

      const state = (el as unknown as { _familyState: FamilyState })._familyState;
      internals._onFamilyState({ ...state, resetTime: '05:30' });
      const armed = internals._midnightTimer;
      assert.ok(armed, 'timer armed after the reset time changed');

      // Identity alone would pass against a hard-coded boundary — assert the wake
      // times instead: midnight (15h), then 05:30 (5.5h later), not the old 03:00.
      renders.length = 0;
      mock.timers.tick(15 * 60 * 60 * 1000);
      assert.equal(renders.length, 1, 'woke at midnight');
      mock.timers.tick(3 * 60 * 60 * 1000);
      assert.equal(renders.length, 1, 'did NOT wake at the superseded 03:00');
      mock.timers.tick(2.5 * 60 * 60 * 1000);
      assert.equal(renders.length, 2, 'woke at the new 05:30 boundary');

      // An unchanged reset time must not re-arm (that would reset the countdown
      // on every ~20s poll and the boundary wake would never land).
      const running = internals._midnightTimer;
      internals._onFamilyState({ ...state, resetTime: '05:30' });
      assert.equal(internals._midnightTimer, running, 'unchanged reset time does not re-arm');
    } finally {
      mock.timers.reset();
    }
  });
});

describe('lucarne-chores-card rewards balance (phase 4)', () => {
  const rewardsState = (balance: number, withReward = true) => ({
    is_admin: false,
    balances: { anna: balance, bob: 0 },
    rewards: withReward
      ? [{ id: 1, name: 'Movie', cost: 10, description: '', poolable: true, archived: false }]
      : [],
    claims: [],
    settings: { streak_daily_bonus: 0, streak_milestones: [] },
  });

  function routine(points = 2): RenderableTask {
    return {
      uid: 'p-1',
      summary: 'Make bed',
      status: 'needs_action',
      due: null,
      description: '',
      metadata: {
        item_uid: 'p-1',
        member_slug: 'anna',
        assignee_slug: '',
        type: 'routine',
        recurrence: 'FREQ=DAILY',
        icon: '',
        source: 'manual',
        time_of_day: 'anytime',
        points,
      },
    };
  }

  function stateWith(balance: number, fetchedAt: number, withReward = true): FamilyState {
    return {
      members: GET_FAMILY_RESPONSE.members as MemberSummary[],
      tasksByMember: new Map([['anna', [routine()]], ['bob', []], ['household', []]]),
      streakByMember: new Map([['anna', 0], ['bob', 0]]),
      taskMetadataByUid: new Map(),
      resetTime: '03:00',
      streakCheckTime: '02:00',
      integrationError: null,
      rewards: rewardsState(balance, withReward),
      rewardsFetchedAt: fetchedAt,
    } as FamilyState;
  }

  function push(el: LucarneChoresCard, s: FamilyState) {
    (el as unknown as { _onFamilyState(s: FamilyState): void })._onFamilyState(s);
  }

  function pillText(el: LucarneChoresCard, index = 0): string | null {
    const col = el.shadowRoot!.querySelectorAll('lucarne-member-column')[index];
    const pill = col?.shadowRoot?.querySelector('lucarne-reward-balance-pill');
    return pill?.shadowRoot?.querySelector('.count')?.textContent ?? null;
  }

  async function tick(el: LucarneChoresCard) {
    const col = el.shadowRoot!.querySelector('lucarne-member-column')!;
    const task = (col.shadowRoot!.querySelector('lucarne-task-row') as HTMLElement & { task: RenderableTask }).task;
    const h = el as unknown as { _handleTaskToggle(e: Event): Promise<void> };
    await h._handleTaskToggle(new CustomEvent('task-toggle', { detail: { task } })).catch(() => {});
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
  }

  async function mount(hass = makeFakeHassWithMembers()) {
    const el = await makeCard(['anna', 'household'], hass);
    push(el, stateWith(5, Date.now() - 1000));
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    return el;
  }

  it('shows the balance, and a tick raises it before any new fetch', async () => {
    const el = await mount();
    assert.ok(pillText(el)!.includes('5'));
    await tick(el);
    assert.ok(pillText(el)!.includes('7'), pillText(el)!);
  });

  it('a later push that already includes the earn is not counted twice', async () => {
    const el = await mount();
    await tick(el);
    push(el, stateWith(7, Date.now() + 10));
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(pillText(el)!.includes('7'), pillText(el)!);
  });

  it('a rejected todo.update_item leaves the balance alone', async () => {
    const base = makeFakeHassWithMembers();
    const hass = {
      ...base,
      async callService(): Promise<undefined> {
        throw new Error('nope');
      },
    } as unknown as ReturnType<typeof makeFakeHassWithMembers>;
    const el = await mount(hass);
    await tick(el);
    assert.ok(pillText(el)!.includes('5'));
  });

  it('renders no pill on the household column', async () => {
    const el = await mount();
    assert.equal(pillText(el, 1), null);
    assert.ok(pillText(el, 0));
  });

  it('keeps the pill at 0 when the reward is archived but a claim on it is still pending', async () => {
    const claim = (status: string, claimer: string, contributor: string) => ({
      id: 3, reward_id: 1, reward_name: 'Movie', cost: 10, claimer_slug: claimer, status,
      created_at: '', resolved_at: null, contributors: [{ member_slug: contributor, share: 10 }],
    });
    const withClaims = (claims: unknown[]): FamilyState => {
      const s = stateWith(0, Date.now() - 1000);
      s.rewards = {
        ...rewardsState(0),
        rewards: [{ id: 1, name: 'Movie', cost: 10, description: '', poolable: true, archived: true }],
        claims,
      } as FamilyState['rewards'];
      return s;
    };
    const el = await makeCard(['anna', 'household'], makeFakeHassWithMembers());
    const show = async (claims: unknown[]) => {
      push(el, withClaims(claims));
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 0));
      return pillText(el);
    };

    assert.equal(await show([]), null);
    assert.equal(await show([claim('approved', 'anna', 'anna')]), null);
    assert.equal(await show([claim('pending', 'bob', 'bob')]), null);
    assert.ok(await show([claim('pending', 'anna', 'anna')]));
    assert.ok(await show([claim('pending', 'bob', 'anna')]), 'a pooled contributor sees it too');
  });

  it('show_rewards: false hides the pill', async () => {
    const el = await mount();
    el.setConfig({ type: 'custom:lucarne-chores-card', members: ['anna'], show_rewards: false });
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(pillText(el), null);
  });

  describe('rewards modal', () => {
    const claimedHass = () => {
      const base = makeFakeHassWithMembers();
      return {
        ...base,
        async callService(d: string, svc: string) {
          if (svc === 'claim_reward') return { response: { claim_id: 9, shares: { anna: 10 } } };
          return undefined;
        },
      } as unknown as ReturnType<typeof makeFakeHassWithMembers>;
    };

    const pillButton = (el: LucarneChoresCard) =>
      el.shadowRoot!
        .querySelector('lucarne-member-column')!
        .shadowRoot!.querySelector('lucarne-reward-balance-pill')!
        .shadowRoot!.querySelector('button') as HTMLElement;
    const modal = (el: LucarneChoresCard) => el.shadowRoot!.querySelector('lucarne-rewards-modal') as HTMLElement | null;
    const flush = async (el: LucarneChoresCard) => {
      await new Promise((r) => setTimeout(r, 0));
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 0));
    };
    const mbtn = (el: LucarneChoresCard, text: string) =>
      Array.from(modal(el)!.shadowRoot!.querySelectorAll('button')).find((b) => b.textContent!.trim() === text)!;

    async function mountRich(balance = 15) {
      const el = await makeCard(['anna'], claimedHass());
      push(el, stateWith(balance, Date.now() - 1000));
      await flush(el);
      return el;
    }

    it('tapping the pill mounts the modal', async () => {
      const el = await mountRich();
      assert.equal(modal(el), null);
      pillButton(el).click();
      await flush(el);
      assert.ok(modal(el));
    });

    async function claimMovie(el: LucarneChoresCard) {
      pillButton(el).click();
      await flush(el);
      (modal(el)!.shadowRoot!.querySelector('.claim-btn') as HTMLElement).click();
      await flush(el);
      mbtn(el, 'Claim').click();
      await flush(el);
      await flush(el);
    }
    const pendingEntries = (el: LucarneChoresCard) =>
      Array.from(modal(el)!.shadowRoot!.querySelectorAll('.item')).filter((i) =>
        Array.from(i.querySelectorAll('button')).some((b) => b.textContent!.trim() === 'Cancel'),
      ).length;

    it('a claim reduces the pill at once and shows the pending entry', async () => {
      const el = await mountRich();
      await claimMovie(el);
      assert.equal(pillText(el), '5');
      assert.equal(pendingEntries(el), 1);
      assert.ok(modal(el)!.shadowRoot!.activeElement, 'focus stays in the dialog');
    });

    it('a push from before the claim keeps it', async () => {
      const el = await mountRich();
      await claimMovie(el);
      push(el, stateWith(15, Date.now() - 60_000));
      await flush(el);
      assert.equal(pillText(el), '5');
      assert.equal(pendingEntries(el), 1);
    });

    it('a newer push that includes the claim shows it once, not twice', async () => {
      const el = await mountRich();
      await claimMovie(el);
      const newer = stateWith(5, Date.now() + 10);
      newer.rewards!.claims = [
        { id: 9, reward_id: 1, reward_name: 'Movie', cost: 10, claimer_slug: 'anna', status: 'pending', created_at: '', resolved_at: null, contributors: [{ member_slug: 'anna', share: 10 }] },
      ];
      push(el, newer);
      await flush(el);
      assert.equal(pillText(el), '5');
      assert.equal(pendingEntries(el), 1);
    });

    it('cancel restores the balance immediately', async () => {
      const el = await mountRich();
      pillButton(el).click();
      await flush(el);
      (modal(el)!.shadowRoot!.querySelector('.claim-btn') as HTMLElement).click();
      await flush(el);
      mbtn(el, 'Claim').click();
      await flush(el);
      await flush(el);
      mbtn(el, 'Cancel').click();
      await flush(el);
      mbtn(el, 'Yes, cancel').click();
      await flush(el);
      await flush(el);
      assert.equal(pillText(el), '15');
    });

    it('closing returns focus to the pill and rewards going null closes the modal', async () => {
      const el = await mountRich();
      pillButton(el).click();
      await flush(el);
      modal(el)!.dispatchEvent(new CustomEvent('popover-close', { bubbles: true, composed: true }));
      await flush(el);
      assert.equal(modal(el), null);
      const col = el.shadowRoot!.querySelector('lucarne-member-column')!;
      const pill = col.shadowRoot!.querySelector('lucarne-reward-balance-pill')!;
      assert.equal(pill.shadowRoot!.activeElement, pill.shadowRoot!.querySelector('button'));

      pillButton(el).click();
      await flush(el);
      assert.ok(modal(el));
      push(el, { ...stateWith(15, 0), rewards: null } as FamilyState);
      await flush(el);
      assert.equal(modal(el), null);
    });
  });
});

