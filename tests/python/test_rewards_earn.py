"""Listener-driven earn/revoke of task points."""
from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, patch

from homeassistant.components.todo import TodoItem
from homeassistant.components.todo.const import DATA_COMPONENT, TodoItemStatus
from homeassistant.core import Context, HomeAssistant
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.lucarne_family.completion_listener import (
    _RESET_PENDING_KEY,
    async_start_completion_listener,
)
from custom_components.lucarne_family.const import DOMAIN
from custom_components.lucarne_family.models import Member
from custom_components.lucarne_family.rewards import async_record_task_transition
from custom_components.lucarne_family.rotation import serialize_owners
from custom_components.lucarne_family.store import LucarneFamilyStore, StoreError

_SLUGS = ["anna", "bob"]


def _make_entry(hass: HomeAssistant) -> MockConfigEntry:
    members = [
        Member(
            slug=slug, name=slug.capitalize(), color="#ff0000", avatar=None,
            created_at=datetime.now(UTC), preset="adult-none",
            todo_entity_id=f"todo.{slug}", streak_counter_id="",
        ).to_dict()
        for slug in _SLUGS
    ]
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="Family",
        data={
            "family_name": "Family",
            "members": members,
            "reset_time": "04:00",
            "streak_check_time": "21:00",
            "round_trip": {"enabled": False, "webhook_url": "", "secret": "", "device_name": ""},
            "custom_presets": [],
        },
    )
    entry.add_to_hass(hass)
    return entry


async def _setup(hass: HomeAssistant, tmp_path: Path) -> LucarneFamilyStore:
    await async_setup_component(hass, "local_todo", {})
    await async_setup_component(hass, "todo", {})
    await hass.async_block_till_done()
    for name in ["lucarne_household", *_SLUGS]:
        await hass.config_entries.flow.async_init(
            "local_todo", context={"source": "user"}, data={"todo_list_name": name}
        )
    await hass.async_block_till_done()
    entry = _make_entry(hass)
    store = LucarneFamilyStore(hass, entry.entry_id, str(tmp_path / "lucarne.db"))
    await store.async_init()
    hass.data.setdefault(DOMAIN, {})[entry.entry_id] = {"store": store}
    return store


def _entity(hass: HomeAssistant, entity_id: str) -> Any:
    entity = hass.data[DATA_COMPONENT].get_entity(entity_id)
    assert entity is not None
    return entity


async def _add_item(
    hass: HomeAssistant,
    store: LucarneFamilyStore,
    entity_id: str,
    uid: str,
    *,
    with_metadata: bool = True,
    **meta: Any,
) -> None:
    await _entity(hass, entity_id).async_create_todo_item(
        TodoItem(uid=uid, summary=f"task {uid}", status=TodoItemStatus.NEEDS_ACTION)
    )
    if with_metadata:
        meta.setdefault("member_slug", entity_id.removeprefix("todo."))
        meta.setdefault("type", "routine")
        await store.async_add_task_metadata(item_uid=uid, **meta)
    await hass.async_block_till_done()


async def _set(
    hass: HomeAssistant, entity_id: str, uid: str, status: TodoItemStatus
) -> None:
    await _entity(hass, entity_id).async_update_todo_item(
        TodoItem(uid=uid, summary=f"task {uid}", status=status)
    )
    await hass.async_block_till_done()


def _ledger(store: LucarneFamilyStore) -> list[tuple[str, str, int]]:
    with store._db_connect() as con:
        rows = con.execute(
            "SELECT kind, member_slug, delta FROM points_ledger ORDER BY id"
        ).fetchall()
    return [(r[0], r[1], r[2]) for r in rows]


async def _balances(store: LucarneFamilyStore) -> dict[str, int]:
    return await store.async_get_balances()


async def test_complete_earns_points(hass: HomeAssistant, tmp_path: Path) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "u1", points=5)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})
    events: list[Any] = []
    hass.bus.async_listen("lucarne_family_rewards_updated", events.append)

    await _set(hass, "todo.anna", "u1", TodoItemStatus.COMPLETED)

    unsub()
    assert await _balances(store) == {"anna": 5}
    assert len(events) == 1


async def test_tick_untick_tick_nets_one_award(hass: HomeAssistant, tmp_path: Path) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "u1", points=5)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})

    await _set(hass, "todo.anna", "u1", TodoItemStatus.COMPLETED)
    await _set(hass, "todo.anna", "u1", TodoItemStatus.NEEDS_ACTION)
    await _set(hass, "todo.anna", "u1", TodoItemStatus.COMPLETED)

    unsub()
    assert await _balances(store) == {"anna": 5}
    assert [r[0] for r in _ledger(store)] == ["earn", "revoke", "earn"]


async def test_reset_flip_neither_revokes_nor_blocks_next_earn(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "u1", points=5)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})

    await _set(hass, "todo.anna", "u1", TodoItemStatus.COMPLETED)
    hass.data.setdefault(_RESET_PENDING_KEY, set()).add("u1")
    await _set(hass, "todo.anna", "u1", TodoItemStatus.NEEDS_ACTION)
    assert await _balances(store) == {"anna": 5}
    assert [r[0] for r in _ledger(store)] == ["earn"]

    await _set(hass, "todo.anna", "u1", TodoItemStatus.COMPLETED)
    unsub()
    assert await _balances(store) == {"anna": 10}


async def test_a_reset_logged_late_cannot_mark_a_newer_earn_as_reset(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "u1", points=5)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})
    await _set(hass, "todo.anna", "u1", TodoItemStatus.COMPLETED)
    # That earn belongs to yesterday's cycle, as it does when the daily reset runs.
    with store._db_connect() as con:
        con.execute("UPDATE points_ledger SET cycle = date(cycle, '-1 day')")

    # The reset's log write is slow, and the item is ticked again meanwhile.
    real_append = store.async_append_completion

    async def _slow_reset_append(**kwargs: Any) -> None:
        if kwargs.get("action") == "reset":
            await asyncio.sleep(0.05)
        await real_append(**kwargs)

    store.async_append_completion = _slow_reset_append  # type: ignore[method-assign]
    hass.data.setdefault(_RESET_PENDING_KEY, set()).add("u1")
    entity = _entity(hass, "todo.anna")
    for status in (TodoItemStatus.NEEDS_ACTION, TodoItemStatus.COMPLETED):
        await entity.async_update_todo_item(TodoItem(uid="u1", summary="task u1", status=status))
    await hass.async_block_till_done()

    await _set(hass, "todo.anna", "u1", TodoItemStatus.NEEDS_ACTION)
    await _set(hass, "todo.anna", "u1", TodoItemStatus.COMPLETED)
    unsub()
    assert await _balances(store) == {"anna": 10}


async def test_reset_and_retick_queued_behind_another_item_are_both_seen(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "u1", points=5)
    await _add_item(hass, store, "todo.anna", "u2")
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})
    await _set(hass, "todo.anna", "u1", TodoItemStatus.COMPLETED)
    with store._db_connect() as con:
        con.execute("UPDATE points_ledger SET cycle = date(cycle, '-1 day')")

    # u2's handler holds the list's lock while u1 is reset and ticked again.
    real_append = store.async_append_completion

    async def _slow_u2_append(**kwargs: Any) -> None:
        if kwargs.get("item_uid") == "u2":
            await asyncio.sleep(0.05)
        await real_append(**kwargs)

    store.async_append_completion = _slow_u2_append  # type: ignore[method-assign]
    entity = _entity(hass, "todo.anna")
    await entity.async_update_todo_item(
        TodoItem(uid="u2", summary="task u2", status=TodoItemStatus.COMPLETED)
    )
    hass.data.setdefault(_RESET_PENDING_KEY, set()).add("u1")
    for status in (TodoItemStatus.NEEDS_ACTION, TodoItemStatus.COMPLETED):
        await entity.async_update_todo_item(TodoItem(uid="u1", summary="task u1", status=status))
    await hass.async_block_till_done()

    assert await _balances(store) == {"anna": 10}
    assert "u1" not in hass.data[_RESET_PENDING_KEY]
    # The reset marker was consumed, so an untick now is an undo.
    await _set(hass, "todo.anna", "u1", TodoItemStatus.NEEDS_ACTION)
    unsub()
    assert await _balances(store) == {"anna": 5}


def _block_list_queue(store: LucarneFamilyStore, blocker_uid: str) -> asyncio.Event:
    """Hold the list's handler queue on ``blocker_uid``'s log write until set."""
    release = asyncio.Event()
    real_append = store.async_append_completion

    async def _gated_append(**kwargs: Any) -> None:
        if kwargs.get("item_uid") == blocker_uid:
            await release.wait()
        await real_append(**kwargs)

    store.async_append_completion = _gated_append  # type: ignore[method-assign]
    return release


async def test_a_completion_queued_behind_a_reset_still_earns(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "u1", points=5)
    await _add_item(hass, store, "todo.anna", "blocker", with_metadata=False)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})
    release = _block_list_queue(store, "blocker")
    entity = _entity(hass, "todo.anna")

    await entity.async_update_todo_item(
        TodoItem(uid="blocker", summary="b", status=TodoItemStatus.COMPLETED)
    )
    await entity.async_update_todo_item(
        TodoItem(uid="u1", summary="task u1", status=TodoItemStatus.COMPLETED)
    )
    hass.data.setdefault(_RESET_PENDING_KEY, set()).add("u1")
    await entity.async_update_todo_item(
        TodoItem(uid="u1", summary="task u1", status=TodoItemStatus.NEEDS_ACTION)
    )
    release.set()
    await hass.async_block_till_done()

    unsub()
    assert await _balances(store) == {"anna": 5}


async def test_rotating_completions_queued_across_a_reset_credit_each_owner(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    from custom_components.lucarne_family.reset_logic import async_perform_daily_reset

    store = await _setup(hass, tmp_path)
    await _add_rotating(hass, store, "r1")
    await _add_item(hass, store, "todo.lucarne_household", "blocker", with_metadata=False)
    unsub = async_start_completion_listener(hass, store, {"todo.lucarne_household"})
    release = _block_list_queue(store, "blocker")
    entity = _entity(hass, "todo.lucarne_household")

    await entity.async_update_todo_item(
        TodoItem(uid="blocker", summary="b", status=TodoItemStatus.COMPLETED)
    )
    # anna ticks it while queued; the reset hands the task to bob before that
    # tick's handler runs, and bob ticks it after — all three still queued.
    await entity.async_update_todo_item(
        TodoItem(uid="r1", summary="task r1", status=TodoItemStatus.COMPLETED)
    )
    await async_perform_daily_reset(hass, store)
    assert (await store.async_get_task_metadata("r1") or {})["current_owner"] == "bob"
    await entity.async_update_todo_item(
        TodoItem(uid="r1", summary="task r1", status=TodoItemStatus.COMPLETED)
    )
    release.set()
    await hass.async_block_till_done()

    unsub()
    assert [r for r in _ledger(store) if r[0] == "earn"] == [
        ("earn", "anna", 5), ("earn", "bob", 5)
    ]
    with store._db_connect() as con:
        log = con.execute(
            "SELECT member_slug, action FROM completion_log WHERE item_uid = 'r1' ORDER BY id"
        ).fetchall()
    assert [tuple(r) for r in log] == [
        ("anna", "completed"), ("anna", "reset"), ("bob", "completed")
    ]


async def test_a_queued_chore_completion_earns_before_the_reset_deletes_it(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    from custom_components.lucarne_family.reset_logic import async_perform_daily_reset

    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "c1", type="chore", points=5)
    await _add_item(hass, store, "todo.anna", "blocker", with_metadata=False)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})
    release = _block_list_queue(store, "blocker")
    entity = _entity(hass, "todo.anna")

    for uid in ("blocker", "c1"):
        await entity.async_update_todo_item(
            TodoItem(uid=uid, summary=f"task {uid}", status=TodoItemStatus.COMPLETED)
        )
    reset = hass.async_create_task(async_perform_daily_reset(hass, store))
    await asyncio.sleep(0.01)
    release.set()
    await reset
    await hass.async_block_till_done()

    unsub()
    assert _ledger(store) == [("earn", "anna", 5)]
    assert await store.async_get_task_metadata("c1") is None


async def test_a_chore_unticked_while_the_reset_reads_it_is_not_swept(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    from custom_components.lucarne_family.reset_logic import async_perform_daily_reset

    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "c1", type="chore", points=5)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})
    await _set(hass, "todo.anna", "c1", TodoItemStatus.COMPLETED)
    entity = _entity(hass, "todo.anna")

    reached, release = _gate_first_metadata_read(store, "c1")
    reset = hass.async_create_task(async_perform_daily_reset(hass, store))
    await reached.wait()
    await entity.async_update_todo_item(
        TodoItem(uid="c1", summary="task c1", status=TodoItemStatus.NEEDS_ACTION)
    )
    release.set()
    await reset
    await hass.async_block_till_done()

    unsub()
    assert [i.uid for i in entity.todo_items] == ["c1"]
    assert await store.async_get_task_metadata("c1") is not None


async def _call_while_queued(
    hass: HomeAssistant, store: LucarneFamilyStore, service: str, data: dict[str, Any]
) -> None:
    """Tick u1 behind a blocked handler, run ``service`` meanwhile, then unblock."""
    from custom_components.lucarne_family.task_service import async_setup_services

    entry = hass.config_entries.async_entries(DOMAIN)[0]
    await async_setup_services(hass, entry.entry_id)
    release = _block_list_queue(store, "blocker")
    entity = _entity(hass, "todo.anna")
    for uid in ("blocker", "u1"):
        await entity.async_update_todo_item(
            TodoItem(uid=uid, summary=f"task {uid}", status=TodoItemStatus.COMPLETED)
        )
    call = hass.async_create_task(
        hass.services.async_call(DOMAIN, service, data, blocking=True)
    )
    await asyncio.sleep(0.01)
    release.set()
    await call
    await hass.async_block_till_done()


async def test_a_queued_completion_earns_with_the_points_it_was_ticked_under(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "u1", points=5)
    await _add_item(hass, store, "todo.anna", "blocker", with_metadata=False)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})

    await _call_while_queued(hass, store, "update_task_metadata", {"uid": "u1", "points": 0})

    unsub()
    assert _ledger(store) == [("earn", "anna", 5)]


async def test_a_queued_completion_earns_before_delete_task_removes_it(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "u1", type="chore", points=5)
    await _add_item(hass, store, "todo.anna", "blocker", with_metadata=False)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})

    await _call_while_queued(hass, store, "delete_task", {"uid": "u1"})

    unsub()
    assert _ledger(store) == [("earn", "anna", 5)]
    assert await store.async_get_task_metadata("u1") is None


async def test_an_options_update_keeps_a_queued_reset_ahead_of_new_completions(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    from custom_components.lucarne_family import async_options_updated

    store = await _setup(hass, tmp_path)
    entry = hass.config_entries.async_entries(DOMAIN)[0]
    entry_data = hass.data[DOMAIN][entry.entry_id]
    await _add_item(hass, store, "todo.anna", "u1", points=5)
    await _add_item(hass, store, "todo.anna", "blocker", with_metadata=False)
    entry_data["unsub_listener"] = async_start_completion_listener(hass, store, {"todo.anna"})
    await _set(hass, "todo.anna", "u1", TodoItemStatus.COMPLETED)
    with store._db_connect() as con:
        con.execute("UPDATE points_ledger SET cycle = date(cycle, '-1 day')")

    # The old listener's reset row is stuck behind the blocker when options change.
    release = _block_list_queue(store, "blocker")
    entity = _entity(hass, "todo.anna")
    await entity.async_update_todo_item(
        TodoItem(uid="blocker", summary="b", status=TodoItemStatus.COMPLETED)
    )
    hass.data.setdefault(_RESET_PENDING_KEY, set()).add("u1")
    await entity.async_update_todo_item(
        TodoItem(uid="u1", summary="task u1", status=TodoItemStatus.NEEDS_ACTION)
    )
    with patch(
        "custom_components.lucarne_family.automation_writer.async_write_managed_automations",
        AsyncMock(return_value=lambda: None),
    ):
        await async_options_updated(hass, entry)
    await entity.async_update_todo_item(
        TodoItem(uid="u1", summary="task u1", status=TodoItemStatus.COMPLETED)
    )
    release.set()
    await hass.async_block_till_done()

    await _set(hass, "todo.anna", "u1", TodoItemStatus.NEEDS_ACTION)
    await _set(hass, "todo.anna", "u1", TodoItemStatus.COMPLETED)
    entry_data["unsub_listener"]()
    assert await _balances(store) == {"anna": 10}
    assert [r[0] for r in _ledger(store)] == ["earn", "earn", "revoke", "earn"]


async def test_unadopted_item_earns_nothing(hass: HomeAssistant, tmp_path: Path) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "u1", with_metadata=False)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})

    await _set(hass, "todo.anna", "u1", TodoItemStatus.COMPLETED)

    unsub()
    assert _ledger(store) == []


async def _add_rotating(hass: HomeAssistant, store: LucarneFamilyStore, uid: str) -> None:
    await _add_item(
        hass, store, "todo.lucarne_household", uid,
        member_slug="household", type="rotating", points=5,
        rotation_owners=serialize_owners(["anna", "bob"]), current_owner="anna",
    )


async def test_rotating_credits_owner_and_revokes_from_same_member(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_rotating(hass, store, "r1")
    unsub = async_start_completion_listener(hass, store, {"todo.lucarne_household"})

    await _set(hass, "todo.lucarne_household", "r1", TodoItemStatus.COMPLETED)
    assert await _balances(store) == {"anna": 5}

    await store.async_update_task_metadata("r1", current_owner="bob")
    await _set(hass, "todo.lucarne_household", "r1", TodoItemStatus.NEEDS_ACTION)

    unsub()
    assert await _balances(store) == {"anna": 0}
    assert _ledger(store)[-1] == ("revoke", "anna", -5)


async def test_revoke_uses_earned_points_not_current(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "u1", points=5)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})

    await _set(hass, "todo.anna", "u1", TodoItemStatus.COMPLETED)
    await store.async_update_task_metadata("u1", points=8)
    await _set(hass, "todo.anna", "u1", TodoItemStatus.NEEDS_ACTION)

    unsub()
    assert _ledger(store)[-1] == ("revoke", "anna", -5)


async def test_undo_revokes_after_rotating_task_became_household_chore(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_rotating(hass, store, "r1")
    unsub = async_start_completion_listener(hass, store, {"todo.lucarne_household"})

    await _set(hass, "todo.lucarne_household", "r1", TodoItemStatus.COMPLETED)
    await store.async_update_task_metadata("r1", type="chore", points=0)
    await _set(hass, "todo.lucarne_household", "r1", TodoItemStatus.NEEDS_ACTION)

    unsub()
    assert await _balances(store) == {"anna": 0}


async def test_a_queued_tick_and_untick_net_zero(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "u1", points=5)
    await _add_item(hass, store, "todo.anna", "blocker", with_metadata=False)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})
    release = _block_list_queue(store, "blocker")
    entity = _entity(hass, "todo.anna")

    await entity.async_update_todo_item(
        TodoItem(uid="blocker", summary="b", status=TodoItemStatus.COMPLETED)
    )
    for status in (TodoItemStatus.COMPLETED, TodoItemStatus.NEEDS_ACTION):
        await entity.async_update_todo_item(TodoItem(uid="u1", summary="task u1", status=status))
    release.set()
    await hass.async_block_till_done()

    unsub()
    assert await _balances(store) == {"anna": 0}
    assert [r[0] for r in _ledger(store)] == ["earn", "revoke"]


async def test_rewards_failure_does_not_break_completion_logging(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "u1", points=5)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})
    completed: list[Any] = []
    hass.bus.async_listen("lucarne_family_task_completed", completed.append)

    with patch.object(
        store, "async_ledger_record_earn", AsyncMock(side_effect=StoreError("boom"))
    ):
        await _set(hass, "todo.anna", "u1", TodoItemStatus.COMPLETED)

    unsub()
    with store._db_connect() as con:
        n = con.execute("SELECT COUNT(*) FROM completion_log").fetchone()[0]
    assert n == 1
    assert len(completed) == 1


async def test_plain_household_chore_earns_nothing(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(
        hass, store, "todo.lucarne_household", "h1", member_slug="household",
        type="chore", points=5,
    )
    unsub = async_start_completion_listener(hass, store, {"todo.lucarne_household"})

    await _set(hass, "todo.lucarne_household", "h1", TodoItemStatus.COMPLETED)

    unsub()
    assert _ledger(store) == []


async def test_earn_credits_the_user_who_ticked_not_a_later_writer(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "u1", points=5)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})
    original = store.async_append_completion

    async def _someone_else_writes_meanwhile(**kwargs: Any) -> None:
        # Another user changes the list while the handler is between awaits.
        state = hass.states.get("todo.anna")
        assert state is not None
        hass.states.async_set(
            "todo.anna",
            state.state,
            state.attributes,
            force_update=True,
            context=Context(user_id="later"),
        )
        await original(**kwargs)

    with patch.object(store, "async_append_completion", _someone_else_writes_meanwhile):
        _entity(hass, "todo.anna").async_set_context(Context(user_id="ticker"))
        await _set(hass, "todo.anna", "u1", TodoItemStatus.COMPLETED)

    unsub()
    with store._db_connect() as con:
        actors = [r[0] for r in con.execute("SELECT actor_user_id FROM points_ledger")]
    assert actors == ["ticker"]


async def test_earn_for_a_member_gone_while_waiting_writes_nothing(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "u1", points=5)
    metadata = await store.async_get_task_metadata("u1")
    # anna is removed while the earn waits on the lock.
    await store.async_save_members([m for m in store.get_members() if m.slug != "anna"])

    await async_record_task_transition(
        hass, store, entity_id="todo.anna", uid="u1", action="completed",
        metadata=metadata, member_slug="anna", summary="s",
        actor_user_id=None, observed_at=datetime.now(UTC),
    )

    assert _ledger(store) == []


async def test_earn_resolved_before_a_rename_credits_the_new_slug(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.bob", "u1", points=5)
    metadata = await store.async_get_task_metadata("u1")

    # The listener resolved "anna_before_rename"; the store now says bob owns it.
    await async_record_task_transition(
        hass, store, entity_id="todo.bob", uid="u1", action="completed",
        metadata=metadata, member_slug="anna_before_rename", summary="s",
        actor_user_id=None, observed_at=datetime.now(UTC),
    )

    assert _ledger(store) == [("earn", "bob", 5)]


def _gate_first_metadata_read(
    store: LucarneFamilyStore, uid: str
) -> tuple[asyncio.Event, asyncio.Event]:
    """Hold the first ``async_get_task_metadata(uid)`` until released: (reached, release)."""
    reached, release = asyncio.Event(), asyncio.Event()
    real_get = store.async_get_task_metadata

    async def _gated_get(item_uid: str) -> dict[str, Any] | None:
        if item_uid == uid and not reached.is_set():
            reached.set()
            await release.wait()
        return await real_get(item_uid)

    store.async_get_task_metadata = _gated_get  # type: ignore[method-assign]
    return reached, release


async def _tick_behind_blocker(hass: HomeAssistant, *uids: str) -> None:
    entity = _entity(hass, "todo.anna")
    for uid in ("blocker", *uids):
        await entity.async_update_todo_item(
            TodoItem(uid=uid, summary=f"task {uid}", status=TodoItemStatus.COMPLETED)
        )


async def _service_with_a_tick_during_its_read(
    hass: HomeAssistant, store: LucarneFamilyStore, service: str, data: dict[str, Any]
) -> None:
    """Tick u1 once ``service`` is past any drain and reading its metadata."""
    from custom_components.lucarne_family.task_service import async_setup_services

    entry = hass.config_entries.async_entries(DOMAIN)[0]
    await async_setup_services(hass, entry.entry_id)
    reached, release_read = _gate_first_metadata_read(store, "u1")
    release_queue = _block_list_queue(store, "blocker")
    call = hass.async_create_task(
        hass.services.async_call(DOMAIN, service, data, blocking=True)
    )
    await reached.wait()
    await _tick_behind_blocker(hass, "u1")
    release_read.set()
    await call
    release_queue.set()
    await hass.async_block_till_done()


async def test_a_tick_seen_while_update_task_metadata_reads_earns_its_points(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "u1", points=5)
    await _add_item(hass, store, "todo.anna", "blocker", with_metadata=False)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})

    await _service_with_a_tick_during_its_read(
        hass, store, "update_task_metadata", {"uid": "u1", "points": 0}
    )

    unsub()
    assert _ledger(store) == [("earn", "anna", 5)]
    assert (await store.async_get_task_metadata("u1") or {})["points"] == 0


async def test_a_tick_seen_while_delete_task_reads_still_earns(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "u1", type="chore", points=5)
    await _add_item(hass, store, "todo.anna", "blocker", with_metadata=False)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})

    await _service_with_a_tick_during_its_read(hass, store, "delete_task", {"uid": "u1"})

    unsub()
    assert _ledger(store) == [("earn", "anna", 5)]
    assert await store.async_get_task_metadata("u1") is None


async def test_a_retick_seen_while_the_reset_reads_still_earns_after_the_sweep(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    from custom_components.lucarne_family.reset_logic import async_perform_daily_reset

    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "c1", type="chore", points=5)
    await _add_item(hass, store, "todo.anna", "blocker", with_metadata=False)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})
    await _set(hass, "todo.anna", "c1", TodoItemStatus.COMPLETED)
    entity = _entity(hass, "todo.anna")

    # The sweep reads c1's row; meanwhile c1 is unticked and ticked again behind
    # a blocked handler, so both handlers run only after the sweep deleted it.
    reached, release_read = _gate_first_metadata_read(store, "c1")
    release_queue = _block_list_queue(store, "blocker")
    reset = hass.async_create_task(async_perform_daily_reset(hass, store))
    await reached.wait()
    await entity.async_update_todo_item(
        TodoItem(uid="blocker", summary="b", status=TodoItemStatus.COMPLETED)
    )
    for status in (TodoItemStatus.NEEDS_ACTION, TodoItemStatus.COMPLETED):
        await entity.async_update_todo_item(TodoItem(uid="c1", summary="task c1", status=status))
    release_read.set()
    await asyncio.sleep(0.01)
    release_queue.set()
    await reset
    await hass.async_block_till_done()

    unsub()
    assert [r[0] for r in _ledger(store)] == ["earn", "revoke", "earn"]
    assert await _balances(store) == {"anna": 5}
    assert await store.async_get_task_metadata("c1") is None


async def test_a_completion_queued_across_a_rename_logs_and_earns_under_the_new_slug(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _setup(hass, tmp_path)
    await _add_item(hass, store, "todo.anna", "u1", points=5)
    await _add_item(hass, store, "todo.anna", "blocker", with_metadata=False)
    unsub = async_start_completion_listener(hass, store, {"todo.anna"})

    # Hold the list's queue after the blocker's log write, outside any lock.
    release = asyncio.Event()
    real_record = async_record_task_transition

    async def _gated_record(*args: Any, **kwargs: Any) -> None:
        if kwargs.get("uid") == "blocker":
            await release.wait()
        await real_record(*args, **kwargs)

    with patch(
        "custom_components.lucarne_family.completion_listener.async_record_task_transition",
        _gated_record,
    ):
        await _tick_behind_blocker(hass, "u1")
        await asyncio.sleep(0.01)
        # The options flow's rename: migration and member save under rewards_lock.
        async with store.rewards_lock:
            await store.async_rename_member_slug("anna", "ann")
            await store.async_save_members(
                [
                    Member.from_dict({**m.to_dict(), "slug": "ann"}) if m.slug == "anna" else m
                    for m in store.get_members()
                ]
            )
        release.set()
        await hass.async_block_till_done()

    unsub()
    with store._db_connect() as con:
        logged = [
            r[0]
            for r in con.execute("SELECT member_slug FROM completion_log WHERE item_uid = 'u1'")
        ]
    assert logged == ["ann"]
    assert _ledger(store) == [("earn", "ann", 5)]
