"""Which kinds of job a machine's `axor-wrap worker` runs (machines.jobs).

A worker says so in its heartbeat — a skill eval, a tree of agents — and is
offered only those: an older worker never said, and is offered skill evals
alone, never a tree run it would mistake for one. Null until it says.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0043"
down_revision = "0042"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "jobs" not in {c["name"] for c in sa.inspect(op.get_bind()).get_columns("machines")}:
        op.add_column("machines", sa.Column("jobs", sa.Text, nullable=True))


def downgrade() -> None:
    op.drop_column("machines", "jobs")
