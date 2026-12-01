"""The repositories a machine's `axor-wrap daemon` reports, with their skills
(machines.repos).

A job that works in a repository names one of these paths, and a skill job one
of that repository's skills: the plane checks both against what the machine
said, so the browser never picks a path of its own. Null until it says.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0044"
down_revision = "0043"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "repos" not in {c["name"] for c in sa.inspect(op.get_bind()).get_columns("machines")}:
        op.add_column("machines", sa.Column("repos", sa.Text, nullable=True))


def downgrade() -> None:
    op.drop_column("machines", "repos")
