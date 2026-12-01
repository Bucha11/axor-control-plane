"""A node's activity for a day is one row, however its reports arrive."""
from __future__ import annotations


async def test_two_first_reports_of_a_day_side_by_side_do_not_fail(tmp_path, monkeypatch) -> None:  # noqa: ANN001
    """Both saw no row for today and both inserted: the second one used to
    raise out of the telemetry route as a 500."""
    import sqlalchemy as sa
    from axor_backend import storage as storage_mod
    from axor_backend.storage import Store, init_db
    from sqlalchemy.ext.asyncio import create_async_engine

    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/race.db")
    await init_db(engine)
    store = Store(engine)
    await store.record_node_activity("bot-1", "2026-12-01")
    real_select = storage_mod.select
    # the window between the check and the insert: the check does not see the row yet
    monkeypatch.setattr(storage_mod, "select", lambda *cols: real_select(*cols).where(sa.false()))
    await store.record_node_activity("bot-1", "2026-12-01")
    monkeypatch.setattr(storage_mod, "select", real_select)
    async with store.engine.begin() as conn:
        count = sa.select(sa.func.count()).select_from(storage_mod.node_activity)
        n = (await conn.execute(count)).scalar()
    assert n == 1
