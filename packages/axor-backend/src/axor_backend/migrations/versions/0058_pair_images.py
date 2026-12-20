"""Pictures sent with a pair's note (routers/pair_api): kept for a week."""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0058"
down_revision = "0057"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "pair_images" in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        "pair_images",
        sa.Column("id", sa.Integer, primary_key=True, autoincrement=True),
        sa.Column("org_id", sa.String(64), nullable=False, index=True),
        sa.Column("token", sa.String(64), nullable=False, index=True),
        sa.Column("node_id", sa.String(128), nullable=False),
        sa.Column("by", sa.String(255), nullable=False, server_default=""),
        sa.Column("note_id", sa.Integer, nullable=True, index=True),
        sa.Column("data", sa.LargeBinary, nullable=False),
        sa.Column("ts", sa.String(40), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("pair_images")
