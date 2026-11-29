# Card options (YAML reference)

Every card has a **visual editor** — add a card, click **Edit**, and configure it
with form controls. You rarely need to touch YAML. This page is the full reference
for the options behind that editor, for anyone who prefers editing YAML directly.

## `lucarne-today-card`

```yaml
type: custom:lucarne-today-card
title: Today            # optional, default "Today"
calendars:
  # Display names come from each calendar's friendly_name in HA — rename via
  # Settings → Devices & services → Entities. The label: field is deprecated
  # and ignored; safe to remove from existing configs.
  - entity: calendar.family
    color: "#a8d8b9"    # any CSS color; shown as left-border dot on events
  - entity: calendar.ingrid
    color: "#c8b4e0"
weather: weather.forecast_home      # optional
tasks: todo.ingrid_tasks            # optional; shows task-count badge (raw todo entity mode)
presence:                           # optional; shows home/away pills in header
  - entity: binary_sensor.anton_home
    name: A
  - entity: binary_sensor.ingrid_home
    name: I
agenda_show_tomorrow: false         # optional, default false; agenda shows today only,
                                    #   set true to also include tomorrow under a
                                    #   "Tomorrow" divider (scrolls if long)
max_tasks: 5                        # optional, default 5; max ACTIVE tasks shown — extra
                                    #   tasks stay hidden (not scrollable). Crossed-out
                                    #   completions reuse their own slot when
                                    #   refill_tasks_on_complete is false, so the row count is
                                    #   unchanged; when it is true they are extra rows ON TOP
                                    #   of the active ones, capped at max_tasks. Either way a
                                    #   crossed row stays in the slot it occupied until the
                                    #   card goes away and comes back.
refill_tasks_on_complete: false     # optional, default false; when false a completed task
                                    #   keeps its slot (crossed out) and it is NOT refilled
                                    #   from the backlog. Set true for a rolling list, where
                                    #   the backlog slides up and the crossed row becomes an
                                    #   extra row rather than holding a slot.
fill_viewport: false                # optional, default false; at Auto height the card sizes
                                    #   to its content. Set true to fill the viewport instead
                                    #   (wall-tablet kiosk). See "Card height" below.
section_order:                      # optional; drag to reorder in the visual editor
  - calendar
  - weather
  - tasks

# Lucarne Family integration toggles (both default false; require the integration)
household_tasks_from_integration: false   # if true, ignores tasks: and shows household tasks from integration
show_family_ready_pill: false             # if true, shows N/M ready pill in header
```

> **Backward compat**: `tasks: todo.ingrid_tasks` (raw entity mode) continues to work. Setting
> `household_tasks_from_integration: true` replaces it with the integration-backed household list.

### Task notes

A task whose todo item has a description shows it as a muted one-line note under the
summary; tapping that line expands it to the full text and tapping again collapses it. The
expand and collapse are animated (skipped when the system asks for reduced motion).
Tapping the row itself still completes the task — the note stops its own taps from reaching
the row.

Screen readers announce the note as the row's description, so they get the full text
whether or not it is expanded. Notes are read-only here: Lucarne has no way to author one,
so they come from HA's own todo UI or the Apple Reminders bridge. A description containing
only the bridge's `[apple:UUID]` sentinel counts as no note and renders nothing.

Links inside a note are live: any `http`/`https` URL — or a bare `www.` host, which is
opened over `https` — renders as a link that opens in a new tab, reachable by tap or by
tabbing to it and pressing Enter. Following a link neither expands the note nor completes
the task. Nothing else is linkified, so a note carrying a `javascript:` or `data:` URL
stays inert text.

### Crossed-out completions

Completing a task no longer makes it vanish. It stays on screen struck through, in the slot
it occupied, so an accidental tap is obvious and can be undone by tapping it again. Crossed
rows move to the bottom of the list once the card goes away and comes back — a dashboard
view switch, or the kiosk display sleeping — so they never reorder under your finger. The
count badge keeps showing only the work remaining.

A crossed row does require the todo entity to keep returning the completed item. Every entity
Lucarne is used with does today — `todo.get_items` is called with no `status` filter and HA
returns completed items when it is absent — but a provider that dropped them would leave the
slot burned and empty instead, exactly as it behaved before this feature.

They clear at local midnight. Note they also clear on a **full dashboard reload** or an HA
frontend update: the record is per-browser session state, deliberately not persisted, and the
cards cannot date a completion they did not witness — their `TodoItem` type does not read the
`completed` field that HA and `local_todo` do in fact provide.

## `lucarne-calendar-card`

```yaml
type: custom:lucarne-calendar-card
title: Calendar         # optional, default "Calendar"
calendars:
  - entity: calendar.family
    color: "#a8d8b9"
  - entity: calendar.ingrid
    color: "#c8b4e0"
  - entity: calendar.anton
    color: "#a8c5e8"
visible_hours:          # optional; crop the time grid to these hours
  start: "07:00"
  end:   "21:00"
# Rolling window options (all optional — defaults shown):
min_days: 3             # never show fewer day columns than this
max_days: 7             # cap at this many columns even on wide screens
min_col_width: 140      # refuse to make columns narrower than this (px)
max_col_width: 220      # show more days if columns would be wider than this (px)
show_create_button: true  # optional; shows a + button on empty slots
fill_viewport: false    # optional; see "Card height" below
# NOTE: week_starts_on is deprecated and silently ignored
```

## Card height

In a `sections` view the dashboard's **Layout** tab sets the height of every card:

- **Auto height** (the default): the card sizes to its content. On the Calendar card,
  `visible_hours` sets how tall the time grid is; on the Chores card every member's full
  list shows, so a long list makes a tall card.
- **A fixed row count**: the card fills the grid cell and scrolls inside it. On the Chores
  card each member's list scrolls on its own, with the streaks pinned at the bottom; on a
  wall tablet, this is how to keep a long Chores card to one screen. Each card has a minimum
  (Today 3 rows, Calendar 4, Chores 7), and Home Assistant raises a smaller count to it.
  The Layout tab slider stops at 8 rows for every card; for a taller card, set the count in
  the card's YAML (**Show code editor**):

  ```yaml
  grid_options:
    rows: 14
  ```

  A row is 56px plus an 8px gap, so N rows are `N × 64 − 8` px tall. To fill a screen, take
  the height left for the card and round `(height + 8) ÷ 64` down. The
  [iPad landscape](ipad-landscape.md#dashboard-layout) layout is a worked example.

- **`fill_viewport: true`** (Today, Calendar and Chores): at Auto height the card fills the
  viewport, and the cards line up side by side. This suits a wall tablet in kiosk mode,
  not a desktop browser, where the card grows as the page zooms out. A fixed row count still
  wins: the card never grows past its grid cell.

## `lucarne-chores-card`

> **Requires the Lucarne Family integration** to be set up. Without it the card shows
> an error block. Old YAML configs with a `kids:` array also show an upgrade block.

```yaml
type: custom:lucarne-chores-card
title: Chores           # optional, default "Chores"
members:                # slugs of members to show — must match integration members
  - anna
  - bob
  - household           # optional; shows the shared todo.lucarne_household list
show_routines: true     # optional, default true
show_tasks: true        # optional, default true
show_streak: true       # optional, default true
show_rewards: true      # optional, default true — points balance and rewards modal
fill_viewport: false    # optional; see "Card height" above
auto_scroll: true       # optional, default true — scroll each column to the
                        # section matching the current time of day
afternoon_start: '12:00' # optional, default 12:00 — local time the columns
                        # switch to the Afternoon section
night_start: '19:00'    # optional, default 19:00 — local time the columns
                        # switch to the Night section
```

Member slugs are derived from names entered in the integration (e.g. "Anna" → `anna`).
The visual editor populates and reorders the member list from the integration automatically.

When `auto_scroll` is on (the default), each member column starts scrolled to the
time-of-day section for the current local time, and re-scrolls as the clock crosses
`afternoon_start` and `night_start` — handy for a wall-mounted tablet left open all day.
Manually scrolling a column is preserved until the next threshold (toggling a task
does not jump it back). Set `auto_scroll: false` to keep every column at the top.

### Rewards in the chores card

Each member column ends in a stats bar tinted with the member's colour: the 🔥 streak on
the left (the flame is greyed out until a streak starts) and, with the integration's rewards
in use, the **⭐ points balance** on the right. The points half fills with the accent colour
and reads *reward ready* when the member can afford at least one reward. Tapping it opens the member's rewards: claims waiting for a grown-up (with
**Cancel** for the member who claimed), then every active reward, affordable ones first. An
affordable reward's cost is its **Claim** button, which asks for confirmation first; any other
reward shows its cost as a tag and how many points it still needs. **Claim together** lets
members pool points, with each person's share shown before asking. Task rows that earn points show a **+N** chip. The household column
never shows points. The points half is hidden for a member with a zero balance while no active reward exists,
and everywhere when `show_rewards` is `false`. See [Rewards](integration.md#rewards) for
how the rules work.

![Rewards modal](../images/rewards-modal.png)

### Rotating tasks in the chores card

Rotating tasks are stored in the shared household list but the card routes each one into
the **current owner's column** — not the household column — so the person whose turn it
is always sees it alongside their own tasks.

Visual markers on a rotating task row:

| Element | Meaning |
|---------|---------|
| **↻** badge (right edge) | Indicates this is a rotating task |
| **"next: \<name\>"** hint (below the title) | Shows the next owner in the rotation order; hidden when only one owner is configured |

The **↻ badge** and **"next" hint** are display-only — the backend is authoritative for
actual ownership advancement (at the daily-reset window). The hint is computed client-side
from `rotation_owners` and `current_owner` using the same wrapping logic as the backend,
so it will always agree with what the reset produces.

**Column placement**: `show_tasks` controls whether rotating tasks are visible (same toggle as chores).
The `show_routines` toggle does not affect rotating tasks.

## `lucarne-rewards-admin-card`

> **Requires the Lucarne Family integration.** Put this card on an **admin-only
> dashboard**. Hiding the dashboard is for tidiness: the server enforces admin on
> every write either way, and a non-admin who opens the card sees it read-only.

```yaml
type: custom:lucarne-rewards-admin-card
title: Rewards          # optional
history_limit: 200      # optional, 1–500, default 200 — ledger rows shown on the History tab
```

| Option | Default | Description |
|---|---|---|
| `title` | none | Heading above the tabs. |
| `history_limit` | `200` | How many ledger rows the History tab loads. Must be a whole number from 1 to 500. |

Tabs: **Claims** (approve or reject pending claims; the label shows the pending count),
**Points** (balances, and a **Grant** dialog per member), **Rewards** (add, edit and
archive the catalog), **History** (the points ledger, with refund for approved claims)
and **Settings** (daily and milestone streak bonuses).

![Rewards admin card](../images/rewards-admin.png)
