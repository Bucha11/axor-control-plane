"""A handoff's failure, as one thing however often it comes (handoffs.py):
``fingerprint`` (the error with its numbers and ids taken out), ``seen`` (how
many reports it took) and ``last_seen_ts``. The same failure again counts on
the handoff there is, and one that comes back after the fix reopens it.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0054"
down_revision = "0053"
branch_labels = None
depends_on = None


def upgrade() -> None:
    have = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("handoffs")}
    if "fingerprint" not in have:
        op.add_column("handoffs", sa.Column("fingerprint", sa.String(64), nullable=False,
                                            server_default=""))
        op.create_index("ix_handoffs_fingerprint", "handoffs", ["fingerprint"])
    if "seen" not in have:
        op.add_column("handoffs", sa.Column("seen", sa.Integer, nullable=False,
                                            server_default="1"))
    if "last_seen_ts" not in have:
        op.add_column("handoffs", sa.Column("last_seen_ts", sa.String(40), nullable=True))


def downgrade() -> None:
    op.drop_column("handoffs", "last_seen_ts")
    op.drop_column("handoffs", "seen")
    op.drop_index("ix_handoffs_fingerprint", "handoffs")
    op.drop_column("handoffs", "fingerprint")
