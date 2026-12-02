"""What a machine's heartbeat says of it: its system (machines.platform) and
what it offers beyond jobs (machines.capabilities, a JSON list).

An axor-wrap on native Windows runs the jobs but not remote sessions from the
phone; the console reads this to say so instead of offering pairing that
cannot work. Null until a machine says: an older axor-wrap offers sessions.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0045"
down_revision = "0044"
branch_labels = None
depends_on = None


def upgrade() -> None:
    have = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("machines")}
    if "platform" not in have:
        op.add_column("machines", sa.Column("platform", sa.String(20), nullable=True))
    if "capabilities" not in have:
        op.add_column("machines", sa.Column("capabilities", sa.Text, nullable=True))


def downgrade() -> None:
    op.drop_column("machines", "capabilities")
    op.drop_column("machines", "platform")
