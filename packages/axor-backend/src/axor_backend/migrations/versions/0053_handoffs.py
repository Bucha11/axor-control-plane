"""A production agent hands a problem to the team's coding agents
(handoffs.py): ``handoffs``, and ``pair_notes.handoff_id`` — a message of a
handoff's thread, either way between the production agent and the coding
agents fixing it.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0053"
down_revision = "0052"
branch_labels = None
depends_on = None

_JSON = sa.JSON().with_variant(JSONB(), "postgresql")


def upgrade() -> None:
    inspect = sa.inspect(op.get_bind())
    if "handoffs" not in inspect.get_table_names():
        op.create_table(
            "handoffs",
            sa.Column("org_id", sa.String(64), primary_key=True),
            sa.Column("id", sa.String(40), primary_key=True),
            sa.Column("from_node", sa.String(128), nullable=False, index=True),
            sa.Column("run_id", sa.String(128), nullable=False, server_default=""),
            sa.Column("title", sa.String(300), nullable=False, server_default=""),
            sa.Column("bundle", _JSON, nullable=False),
            sa.Column("redacted", _JSON, nullable=True),
            sa.Column("status", sa.String(20), nullable=False, index=True),
            sa.Column("fixer", _JSON, nullable=True),
            sa.Column("result", _JSON, nullable=True),
            sa.Column("created_by", sa.String(255), nullable=False, server_default=""),
            sa.Column("taken_by", sa.String(255), nullable=False, server_default=""),
            sa.Column("ts", sa.String(40), nullable=False),
            sa.Column("updated_ts", sa.String(40), nullable=False),
        )
    if "handoff_id" not in {c["name"] for c in inspect.get_columns("pair_notes")}:
        op.add_column("pair_notes", sa.Column("handoff_id", sa.String(40), nullable=True))
        op.create_index("ix_pair_notes_handoff_id", "pair_notes", ["handoff_id"])


def downgrade() -> None:
    op.drop_index("ix_pair_notes_handoff_id", "pair_notes")
    op.drop_column("pair_notes", "handoff_id")
    op.drop_table("handoffs")
