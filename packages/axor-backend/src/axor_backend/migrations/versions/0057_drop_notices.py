"""The app's bell is gone (the Inbox says what it said): its kept copies go."""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0057"
down_revision = "0056"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "notices" in sa.inspect(op.get_bind()).get_table_names():
        op.drop_table("notices")


def downgrade() -> None:
    op.create_table(
        "notices",
        sa.Column("id", sa.Integer, primary_key=True, autoincrement=True),
        sa.Column("org_id", sa.String(64), nullable=False, index=True),
        sa.Column("person", sa.String(255), nullable=True, index=True),
        sa.Column("kind", sa.String(40), nullable=False, server_default=""),
        sa.Column("title", sa.String(200), nullable=False, server_default=""),
        sa.Column("body", sa.String(400), nullable=False, server_default=""),
        sa.Column("url", sa.String(400), nullable=False, server_default=""),
        sa.Column("tag", sa.String(200), nullable=False, server_default=""),
        sa.Column("ts", sa.String(40), nullable=False, index=True),
    )
