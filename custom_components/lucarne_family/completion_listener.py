"""State-change listener for managed todo entities (Phase 3-C).

Listens to state changes on all managed todo entities and appends
completion_log rows for every status transition. This is the authoritative
source for the completion log — toggle_task and other callers must NOT append
rows directly.

Reset suppression:
  reset_logic.async_perform_daily_reset marks each UID it is about to reset in
  hass.data["_lucarne_reset_pending"] (a set) before calling
  async_update_todo_item.  When this listener sees a COMPLETED→NEEDS_ACTION
  transition for a UID in that set it logs action="reset" (not "undone") and
  removes the UID from the set, so the row is written exactly once.
"""
from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from homeassistant.components.todo.const import DATA_COMPONENT, TodoItemStatus
from homeassistant.core import CALLBACK_TYPE, CoreState, Event, HomeAssistant, callback
from homeassistant.helpers.event import EventStateChangedData, async_track_state_change_event

from .apple_sentinel_backfill import async_backfill_apple_sentinel
from .const import EVENT_APPLE_WRITEBACK_REQUESTED
from .rewards import async_record_task_transition, resolve_captured_slug
from .store import LucarneFamilyStore
from .task_adoption import resolve_member_slug

_LOGGER = logging.getLogger(__name__)

# Domain-level key for the reset-pending UID set (shared across entries).
_RESET_PENDING_KEY = "_lucarne_reset_pending"
# Domain-level set of subscribed CompletionListeners, so a caller can drain them
# without knowing which entry owns which.
_LISTENERS_KEY = "_lucarne_completion_listeners"


@dataclass
class _Transition:
    uid: str
    action: str  # "appeared", "completed", "undone" or "reset"
    summary: str
    # The task_metadata row as committed when the change was observed (#166).
    metadata: dict[str, Any] | None


@dataclass(frozen=True)
class _StateChange:
    old_snapshot: dict[str, tuple[str, str]]
    new_snapshot: dict[str, tuple[str, str]]
    actor_user_id: str | None
    observed_at: datetime
    transitions: list[_Transition]


class CompletionListener:
    """Unsubscribe callback plus a drain for the handlers it has queued.

    Each change is diffed, and its task metadata captured from the store's
    cache, when it is observed; queued handlers act on that record and never
    re-read metadata, so an edit, delete or rotation advance landing while one
    waits cannot change what it earns or whom it credits (#166). Draining is for
    callers whose *reads* must see queued writes (the ledger, the completion log).
    Unsubscribing stops new handlers but leaves queued ones running.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        unsub: CALLBACK_TYPE,
        predecessor: CompletionListener | None,
    ) -> None:
        self._hass = hass
        self._unsub = unsub
        self._predecessor = predecessor
        self._tasks: set[asyncio.Task[None]] = set()
        hass.data.setdefault(_LISTENERS_KEY, set()).add(self)

    def __call__(self) -> None:
        self._hass.data.get(_LISTENERS_KEY, set()).discard(self)
        self._unsub()

    def _track(self, task: asyncio.Task[None]) -> None:
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def async_drain(self) -> None:
        """Wait until every handler this listener (or its predecessor) queued is done.

        Covers handlers queued while it waits. ``asyncio.wait`` rather than
        awaiting the tasks, so cancelling the caller never cancels a handler.
        """
        if self._predecessor is not None:
            await self._predecessor.async_drain()
            self._predecessor = None
        while self._tasks:
            await asyncio.wait(set(self._tasks))


async def async_drain_completion_listeners(hass: HomeAssistant) -> None:
    """Drain every subscribed completion listener; returns at once if none are busy."""
    for listener in list(hass.data.get(_LISTENERS_KEY, ())):
        await listener.async_drain()


@callback
def async_start_completion_listener(
    hass: HomeAssistant,
    store: LucarneFamilyStore,
    managed_todo_entity_ids: set[str],
    entry_id: str = "",
    predecessor: CompletionListener | None = None,
) -> CompletionListener:
    """Register state-change listener for managed todo entities.

    Returns a ``CompletionListener``: call it to unsubscribe, await
    ``async_drain()`` to wait out its queued handlers. Pass the listener being
    replaced as ``predecessor`` (unsubscribed first): every handler of the new
    one waits for the old queue, so per-list order survives the swap and no
    change goes unobserved in between.

    State-change compatibility note (pinned HA version):
    HA's local_todo entity does NOT expose an `items` attribute on its state
    object. Instead we maintain an in-memory snapshot per entity and diff
    old-snapshot vs new-snapshot to identify which item changed status.
    A naive `if old_state != new_state: log` would fire on every attribute
    change (e.g. summary renames), producing incorrect log rows.

    HA fires state_changed during the initial state restoration window (~30 s
    after startup). Logging those would produce spurious rows for items that
    were completed before the restart. We guard with a started flag and
    EVENT_HOMEASSISTANT_STARTED.
    """
    if not managed_todo_entity_ids:
        return CompletionListener(hass, lambda: None, predecessor)

    # Per-entity item snapshots: {entity_id: {uid: (status, summary)}}
    _snapshots: dict[str, dict[str, tuple[str, str]]] = {}
    # One handler per list at a time, in the order the changes happened: each
    # writes its log row after an await, so two in flight can land out of order,
    # and a reset row stamped after a newer earn makes that earn look reset (#166).
    _entity_locks: dict[str, asyncio.Lock] = {}
    # Ignore state changes during HA startup state restoration.
    _started: list[bool] = [False]

    def _read_entity_snapshot(entity_id: str) -> dict[str, tuple[str, str]]:
        """Read the current {uid: (status, summary)} snapshot from the todo entity."""
        todo_component = hass.data.get(DATA_COMPONENT)
        if todo_component is None:
            return {}
        entity = todo_component.get_entity(entity_id)
        if entity is None:
            return {}
        result: dict[str, tuple[str, str]] = {}
        for item in entity.todo_items or []:
            if not item.uid:
                continue
            status_str = (
                "completed"
                if item.status == TodoItemStatus.COMPLETED
                else "needs_action"
            )
            result[item.uid] = (status_str, item.summary or "")
        return result

    @callback
    def _on_ha_started(_event: Event) -> None:
        # Re-snapshot all entities at start so the baseline reflects the world as
        # the user sees it. Entities may materialize asynchronously during the startup
        # state restoration window; the initial pre-population below may have seen
        # empty todo_items for those entities.
        for eid in managed_todo_entity_ids:
            _snapshots[eid] = _read_entity_snapshot(eid)
        _started[0] = True
        _LOGGER.debug("Completion listener active (HA started)")

    unsub_started = hass.bus.async_listen_once("homeassistant_started", _on_ha_started)

    # If HA is already running (integration reload after startup), mark started now.
    if hass.state is CoreState.running:
        _started[0] = True
        unsub_started()

    # Pre-populate snapshots so the first user-driven status change is classified
    # correctly. Without this, the old_snapshot would be empty and the first toggle
    # of any item would look like an "appeared" event and be silently skipped.
    for _eid in managed_todo_entity_ids:
        _snapshots[_eid] = _read_entity_snapshot(_eid)

    @callback
    def _on_state_changed(event: Event[EventStateChangedData]) -> None:
        if not _started[0]:
            return
        entity_id: str = event.data.get("entity_id", "")
        if entity_id not in managed_todo_entity_ids:
            return
        # Diff here, synchronously: a handler queued on the list lock that diffed
        # later would see a reset and a re-tick in between as no change at all (#166).
        old_snapshot = _snapshots.get(entity_id, {})
        new_snapshot = _read_entity_snapshot(entity_id)
        _snapshots[entity_id] = new_snapshot
        state = hass.states.get(entity_id)
        change = _StateChange(
            old_snapshot=old_snapshot,
            new_snapshot=new_snapshot,
            actor_user_id=state.context.user_id if state else None,
            observed_at=datetime.now(UTC),
            transitions=_classify(old_snapshot, new_snapshot),
        )
        listener._track(
            hass.async_create_task(
                _async_handle_state_change(entity_id, change),
                name=f"lucarne_completion_{entity_id}",
            )
        )

    def _classify(
        old_snapshot: dict[str, tuple[str, str]],
        new_snapshot: dict[str, tuple[str, str]],
    ) -> list[_Transition]:
        transitions: list[_Transition] = []
        for uid in set(old_snapshot) | set(new_snapshot):
            old_entry = old_snapshot.get(uid)
            new_entry = new_snapshot.get(uid)
            if new_entry is None:
                continue
            metadata = store.get_task_metadata_cached(uid)
            if old_entry is None:
                transitions.append(_Transition(uid, "appeared", new_entry[1], metadata))
                continue
            old_status, new_status = old_entry[0], new_entry[0]
            if old_status == new_status:
                continue
            if new_status == "completed":
                transitions.append(_Transition(uid, "completed", new_entry[1], metadata))
                continue
            # reset_logic marks UIDs in hass.data[_RESET_PENDING_KEY] before
            # calling async_update_todo_item so we log "reset" instead of "undone".
            reset_pending: set[str] = hass.data.get(_RESET_PENDING_KEY, set())
            if uid in reset_pending:
                reset_pending.discard(uid)
                transitions.append(_Transition(uid, "reset", new_entry[1], metadata))
            else:
                transitions.append(_Transition(uid, "undone", new_entry[1], metadata))
        return transitions

    async def _async_handle_state_change(entity_id: str, change: _StateChange) -> None:
        async with _entity_locks.setdefault(entity_id, asyncio.Lock()):
            if predecessor is not None:
                await predecessor.async_drain()
            await _async_process_state_change(entity_id, change)

    async def _async_process_state_change(entity_id: str, change: _StateChange) -> None:
        old_snapshot = change.old_snapshot
        new_snapshot = change.new_snapshot
        actor_user_id = change.actor_user_id

        members_with_completions: set[str] = set()

        for transition in change.transitions:
            uid = transition.uid
            action = transition.action
            summary = transition.summary
            metadata = transition.metadata

            if action == "appeared":
                # Item appeared: check for Apple-sentinel in description and backfill metadata.
                #
                # Deliberately narrow — only bridge-synced items are enrolled here.
                # Adopting *every* appeared uid would hand a `type="chore"` row to
                # items Lucarne did not create (HA's to-do panel, voice, the
                # Companion app), and reset_logic deletes completed chores at the
                # daily reset window: ticking one off in HA's own to-do panel would
                # silently destroy it at 04:00. `metadata is None` is what keeps
                # those items out of the sweep. Un-adopted items are still fully
                # deletable and toggleable — task_service resolves them against the
                # todo entity (issue #111) — and update_task_metadata adopts one on
                # demand when the user actually edits it in Lucarne.
                member_slug_for_backfill = (
                    metadata["member_slug"]
                    if metadata
                    else _resolve_member(entity_id, store)
                )
                if member_slug_for_backfill:
                    await async_backfill_apple_sentinel(
                        hass, store, entity_id, uid, member_slug_for_backfill
                    )
                continue

            member_slug = (
                metadata["member_slug"]
                if metadata
                else _resolve_member(entity_id, store)
            )
            if not member_slug:
                _LOGGER.debug(
                    "No member found for entity %s uid %s; skipping log", entity_id, uid
                )
                continue

            # A rotating task's row goes to whoever owned it when the change was
            # seen, not "household". reset_logic advances current_owner only after
            # its flip is observed, so a reset row names the completer too.
            if metadata and metadata.get("type") == "rotating":
                member_slug = metadata.get("current_owner") or member_slug

            # Under rewards_lock, which a rename holds across its migration, so
            # the row cannot land under a slug the migration already moved.
            async with store.rewards_lock:
                member_slug = resolve_captured_slug(store, uid, member_slug) or member_slug
                await store.async_append_completion(
                    member_slug=member_slug,
                    item_uid=uid,
                    summary=summary,
                    action=action,
                    recurrence_at_time=metadata.get("recurrence", "") if metadata else "",
                    # A tick queued across midnight belongs to the day it was seen on,
                    # or the streak check misses it. A reset keeps the write time: the
                    # open-earn queries order it against earns stamped when written.
                    timestamp=None if action == "reset" else change.observed_at,
                )

            # A rewards failure must never stop completion logging or the event.
            try:
                await async_record_task_transition(
                    hass,
                    store,
                    entity_id=entity_id,
                    uid=uid,
                    action=action,
                    metadata=metadata,
                    member_slug=member_slug,
                    summary=summary,
                    actor_user_id=actor_user_id,
                    observed_at=change.observed_at,
                )
            except Exception:
                _LOGGER.exception("Recording points for %s failed", uid)

            # Per-item completion event — only fires for "completed" transitions.
            # "undone" and "reset" transitions should not trigger automation triggers
            # that listen for "lucarne_family_task_completed".
            if action == "completed":
                hass.bus.async_fire(
                    "lucarne_family_task_completed",
                    {"member": member_slug, "uid": uid, "summary": summary},
                )
                members_with_completions.add(member_slug)

                # Round-trip writeback event: only for apple-sourced tasks.
                if (
                    metadata
                    and metadata.get("source") == "apple"
                    and metadata.get("apple_uid")
                    and entry_id
                ):
                    cfg_entry = hass.config_entries.async_get_entry(entry_id)
                    if cfg_entry is not None:
                        round_trip = cfg_entry.data.get("round_trip", {})
                        if round_trip.get("enabled"):
                            hass.bus.async_fire(
                                EVENT_APPLE_WRITEBACK_REQUESTED,
                                {
                                    "apple_uid": metadata["apple_uid"],
                                    "status": "completed",
                                    "timestamp": datetime.now(UTC).isoformat(),
                                    "device_name": round_trip.get("device_name", "Sync device"),
                                },
                            )

        # Check all-routines-done for each member that had at least one completion.
        # Called once per member (not per UID) to avoid firing the composite event
        # multiple times when several routines complete in the same state change.
        for member_slug in members_with_completions:
            await _maybe_fire_all_routines_done(member_slug, old_snapshot, new_snapshot)

    async def _maybe_fire_all_routines_done(
        member_slug: str,
        old_snapshot: dict[str, tuple[str, str]],
        new_snapshot: dict[str, tuple[str, str]],
    ) -> None:
        """Fire all_routines_done only on the False→True transition.

        Comparing old_snapshot vs new_snapshot ensures the event fires exactly
        once per day per member: when the last outstanding routine is checked off.
        """
        tasks = await store.async_get_tasks_for_member(member_slug)
        routine_uids = {t["item_uid"] for t in tasks if t.get("type") == "routine"}
        if not routine_uids:
            return

        def _all_done(snapshot: dict[str, tuple[str, str]]) -> bool:
            completed = {uid for uid, (status, _) in snapshot.items() if status == "completed"}
            return routine_uids.issubset(completed)

        if _all_done(new_snapshot) and not _all_done(old_snapshot):
            hass.bus.async_fire(
                "lucarne_family_all_routines_done", {"member": member_slug}
            )
            # Phase 3-F: also fire legacy event for backwards compatibility.
            hass.bus.async_fire(
                "ha_lucarne_chores_all_done", {"member": member_slug}
            )

    unsub_track = async_track_state_change_event(
        hass, list(managed_todo_entity_ids), _on_state_changed
    )

    @callback
    def unsub() -> None:
        unsub_track()
        if not _started[0]:
            unsub_started()

    listener = CompletionListener(hass, unsub, predecessor)
    return listener


def _resolve_member(entity_id: str, store: LucarneFamilyStore) -> str:
    """Return the member slug for a todo entity_id, or empty string if not found.

    Delegates to the household-aware resolver: the shared list has no ``Member``
    row, so a plain scan over ``get_members()`` returned "" for it and both
    callers here gate on a truthy slug — which silently dropped every completion
    logged against an un-adopted household item (issue #111).
    """
    return resolve_member_slug(entity_id, store)
