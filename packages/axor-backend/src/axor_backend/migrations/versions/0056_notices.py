"""What was told to a person, kept for the app's bell (routers/notices_api):
every push the plane sends to a person, a machine's owner or the whole
workspace (push.Push) is a row, whether or not they have a device for it.
Sealed remote-session pushes are never kept — the plane cannot read them.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0056"
down_revision = "0055"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "notices" in sa.inspect(op.get_bind()).get_table_names():
        return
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


def downgrade() -> None:
    op.drop_table("notices")
