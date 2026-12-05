"""Allow once: a call a rule refused, asked of the session's developer
(coding_asks), and the signed "allow once" a note carries to the sidecar
(pair_notes.allow, JSON).
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0047"
down_revision = "0046"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspect = sa.inspect(op.get_bind())
    if "allow" not in {c["name"] for c in inspect.get_columns("pair_notes")}:
        op.add_column("pair_notes", sa.Column("allow", sa.Text, nullable=True))
    if "coding_asks" in inspect.get_table_names():
        return
    op.create_table(
        "coding_asks",
        sa.Column("id", sa.Integer, primary_key=True, autoincrement=True),
        sa.Column("org_id", sa.String(64), nullable=False, index=True),
        sa.Column("node_id", sa.String(128), nullable=False, index=True),
        sa.Column("ts", sa.String(40), nullable=False),
        sa.Column("tool", sa.String(64), nullable=False),
        sa.Column("args_hash", sa.String(64), nullable=False),
        sa.Column("detail", sa.Text, nullable=False),
        sa.Column("rule", sa.String(64), nullable=False),
        sa.Column("rule_what", sa.String(255), nullable=False, server_default=""),
        sa.Column("sources", sa.Text, nullable=False, server_default="[]"),
        sa.Column("status", sa.String(16), nullable=False, server_default="asked"),
        sa.Column("answered_ts", sa.String(40), nullable=True),
        sa.Column("answered_by", sa.String(255), nullable=True),
        sa.Column("expires_ts", sa.String(40), nullable=True),
    )


def downgrade() -> None:
    op.drop_table("coding_asks")
    op.drop_column("pair_notes", "allow")
