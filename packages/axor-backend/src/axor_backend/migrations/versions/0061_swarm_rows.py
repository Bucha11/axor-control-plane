"""What grows in a swarm (slots, orders, gate results, refusals, the trace) is a
row each: one document of all of it was written anew with every host's report.

The rows' shape is written out here, not taken from swarm_state: a later
change there must not change what this revision did."""
from __future__ import annotations

import json
from typing import Any

import sqlalchemy as sa
from alembic import op

revision = "0061"
down_revision = "0060"
branch_labels = None
depends_on = None

_KEYS = {"slots": "slot", "orders": "n", "gates": "doc_id", "refusals": "n", "trace": "n"}

_swarms = sa.table("swarms", sa.column("org_id", sa.String), sa.column("swarm", sa.String),
                   sa.column("doc", sa.Text))
_rows = sa.table("swarm_rows", sa.column("org_id", sa.String), sa.column("swarm", sa.String),
                 sa.column("kind", sa.String), sa.column("key", sa.String),
                 sa.column("n", sa.Integer), sa.column("body", sa.Text))


def _names(conn: Any) -> list[Any]:  # noqa: ANN401
    # programs and the factory's boards ("@p/", "@f/") stay one document each
    return [r for r in conn.execute(sa.select(_swarms.c.org_id, _swarms.c.swarm)).all()
            if not r.swarm.startswith("@")]


def _dump(value: Any) -> str:  # noqa: ANN401
    return json.dumps(value, separators=(",", ":"))


def upgrade() -> None:
    conn = op.get_bind()
    if "swarm_rows" not in sa.inspect(conn).get_table_names():
        op.create_table(
            "swarm_rows",
            sa.Column("org_id", sa.String(64), primary_key=True),
            sa.Column("swarm", sa.String(64), primary_key=True),
            sa.Column("kind", sa.String(16), primary_key=True),
            sa.Column("key", sa.String(255), primary_key=True),
            sa.Column("n", sa.Integer, nullable=False),
            sa.Column("body", sa.Text, nullable=False),
        )
    for org, swarm in _names(conn):              # one at a time: each may be megabytes
        here = (_swarms.c.org_id == org, _swarms.c.swarm == swarm)
        doc = json.loads(conn.execute(sa.select(_swarms.c.doc).where(*here)).scalar_one())
        for n, entry in enumerate(doc.get("trace") or [], 1):
            entry["n"] = n
        doc["rounds"] = len(doc.get("trace") or [])
        rows: dict[tuple[str, str], dict[str, Any]] = {}
        for kind, name in _KEYS.items():
            part = doc.pop(kind, None) or []
            items = part.values() if isinstance(part, dict) else part
            for n, item in enumerate(items, 1):
                key = str(item[name])
                rows[kind, key] = {"org_id": org, "swarm": swarm, "kind": kind, "key": key,
                                   "n": n, "body": _dump(item)}
        if rows:
            conn.execute(sa.insert(_rows), list(rows.values()))
        conn.execute(sa.update(_swarms).where(*here).values(doc=_dump(doc)))


def downgrade() -> None:
    conn = op.get_bind()
    for org, swarm in _names(conn):
        here = (_swarms.c.org_id == org, _swarms.c.swarm == swarm)
        doc = json.loads(conn.execute(sa.select(_swarms.c.doc).where(*here)).scalar_one())
        for kind in _KEYS:
            got = conn.execute(sa.select(_rows.c.key, _rows.c.body).where(
                _rows.c.org_id == org, _rows.c.swarm == swarm, _rows.c.kind == kind,
            ).order_by(_rows.c.n)).all()
            doc[kind] = {r.key: json.loads(r.body) for r in got} if kind == "slots" \
                else [json.loads(r.body) for r in got]
        conn.execute(sa.update(_swarms).where(*here).values(doc=_dump(doc)))
    op.drop_table("swarm_rows")
