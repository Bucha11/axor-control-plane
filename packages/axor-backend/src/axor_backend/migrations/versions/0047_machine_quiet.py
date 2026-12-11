"""A machine that went quiet (lifecycle.quiet_machines_once).

machines.running: the sessions its heartbeat says are running (null until it
says); machines.quiet_ts: when the plane told its owner it went quiet, cleared
by its next heartbeat; machines.back_ts: when it came back after that.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0047"
down_revision = "0046"
branch_labels = None
depends_on = None


def upgrade() -> None:
    have = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("machines")}
    if "running" not in have:
        op.add_column("machines", sa.Column("running", sa.Integer, nullable=True))
    if "quiet_ts" not in have:
        op.add_column("machines", sa.Column("quiet_ts", sa.String(40), nullable=True))
    if "back_ts" not in have:
        op.add_column("machines", sa.Column("back_ts", sa.String(40), nullable=True))


def downgrade() -> None:
    op.drop_column("machines", "back_ts")
    op.drop_column("machines", "quiet_ts")
    op.drop_column("machines", "running")
