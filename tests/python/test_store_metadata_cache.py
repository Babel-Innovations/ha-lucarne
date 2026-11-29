"""The in-memory ``task_metadata`` cache must always equal the committed table.

The completion listener captures a task's earning inputs from it synchronously
when it observes a change (#166), so a cache that drifts from SQLite would earn
under values that were never committed, or miss ones that were.
"""
from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest
from homeassistant.core import HomeAssistant

from custom_components.lucarne_family.store import (
    LucarneFamilyStore,
    StoreError,
    StoreIntegrityError,
)

from .test_write_cancellation import UID, _make_store, _WorkerGate


async def _db_rows(store: LucarneFamilyStore) -> dict[str, dict[str, Any]]:
    return {r["item_uid"]: r for r in await store.async_get_all_task_metadata()}


def _cached(store: LucarneFamilyStore, *uids: str) -> dict[str, dict[str, Any]]:
    return {
        uid: row
        for uid in uids
        if (row := store.get_task_metadata_cached(uid)) is not None
    }


async def test_every_write_path_keeps_the_cache_equal_to_the_table(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _make_store(hass, tmp_path)
    uids = ("a", "b", "h")
    await store.async_add_task_metadata(member_slug="anna", item_uid="a", type="routine")
    await store.async_add_task_metadata(member_slug="anna", item_uid="b", type="chore")
    await store.async_add_task_metadata(
        member_slug="household", item_uid="h", type="chore", assignee_slug="anna"
    )
    assert _cached(store, *uids) == await _db_rows(store)

    await store.async_update_task_metadata("a", points=7, recurrence="FREQ=DAILY")
    assert _cached(store, *uids) == await _db_rows(store)

    await store.async_rename_member_slug("anna", "ann")
    assert _cached(store, *uids) == await _db_rows(store)
    assert store.get_task_metadata_cached("b")["member_slug"] == "ann"  # type: ignore[index]
    assert store.get_task_metadata_cached("h")["assignee_slug"] == "ann"  # type: ignore[index]

    await store.async_delete_task_metadata("b")
    assert store.get_task_metadata_cached("b") is None
    assert _cached(store, *uids) == await _db_rows(store)


async def test_init_loads_rows_already_on_disk(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _make_store(hass, tmp_path)
    await store.async_add_task_metadata(member_slug="anna", item_uid=UID, type="routine")

    reopened = LucarneFamilyStore(hass, store._entry_id, store._db_path)
    await reopened.async_init()

    assert reopened.get_task_metadata_cached(UID) == await store.async_get_task_metadata(UID)


async def test_a_refused_update_leaves_the_cache_alone(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _make_store(hass, tmp_path)
    await store.async_add_task_metadata(member_slug="anna", item_uid=UID, type="routine", points=3)

    def _refuse(_row: dict[str, Any]) -> None:
        raise ValueError("refused")

    with pytest.raises(ValueError):
        await store.async_update_task_metadata(UID, check=_refuse, points=9)

    assert store.get_task_metadata_cached(UID)["points"] == 3  # type: ignore[index]


async def test_a_failed_insert_leaves_the_cached_row_alone(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    store = await _make_store(hass, tmp_path)
    await store.async_add_task_metadata(member_slug="anna", item_uid=UID, type="routine")

    with pytest.raises(StoreIntegrityError):
        await store.async_add_task_metadata(member_slug="bob", item_uid=UID, type="chore")
    with (
        patch.object(store, "_db_connect", side_effect=OSError("disk")),
        pytest.raises(StoreError),
    ):
        await store.async_delete_task_metadata(UID)

    assert store.get_task_metadata_cached(UID) == await store.async_get_task_metadata(UID)
    assert store.get_task_metadata_cached(UID)["member_slug"] == "anna"  # type: ignore[index]


async def test_a_cancelled_write_that_lands_is_cached(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    """#118 drains a cancelled write to completion; the cache must follow the row."""
    store = await _make_store(hass, tmp_path)
    gate = _WorkerGate(store)

    async def _write() -> None:
        gate.arm()
        await store.async_add_task_metadata(member_slug="anna", item_uid=UID, type="routine")

    with patch.object(store, "_db_connect", gate.connect):
        writer = asyncio.create_task(_write())
        try:
            await gate.wait_started()
            writer.cancel()
            await asyncio.sleep(0)
        finally:
            gate.release.set()
            with pytest.raises(asyncio.CancelledError):
                await writer

    assert store.get_task_metadata_cached(UID) == await store.async_get_task_metadata(UID)
    assert store.get_task_metadata_cached(UID) is not None


async def test_the_cached_row_is_a_copy(hass: HomeAssistant, tmp_path: Path) -> None:
    store = await _make_store(hass, tmp_path)
    await store.async_add_task_metadata(member_slug="anna", item_uid=UID, type="routine")

    store.get_task_metadata_cached(UID)["points"] = 99  # type: ignore[index]

    assert store.get_task_metadata_cached(UID)["points"] == 0  # type: ignore[index]
