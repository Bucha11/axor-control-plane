"""A new node's first telemetry posts arrive together: none of them fails."""
from __future__ import annotations

import asyncio
import pathlib

import pytest
from axor_backend.app import create_app
from axor_backend.storage import Store


@pytest.fixture
async def store(tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch) -> Store:
    monkeypatch.setenv("AXOR_STALE_SWEEP_INTERVAL", "3600")
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/race.db",
                     operator_keys={}, allow_unsigned=True)
    async with app.router.lifespan_context(app):
        yield app.state.store


async def test_a_new_nodes_first_reports_together_all_land(store: Store) -> None:
    await asyncio.gather(*(
        store.upsert_reported("agent.subagent-1", applied_version=1, level="NORMAL",
                              budget_remaining=n, ts=f"2026-12-16T00:00:{n:02d}+00:00")
        for n in range(20)))
    [row] = [r for r in await store.list_reported() if r["node_id"] == "agent.subagent-1"]
    assert row["level"] == "NORMAL"
