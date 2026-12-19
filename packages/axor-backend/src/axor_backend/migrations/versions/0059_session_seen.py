"""What a person has seen of their laptops' sessions: read on one device,
read on all of them (routers/remote_api)."""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0059"
down_revision = "0058"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "session_seen" in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        "session_seen",
        sa.Column("org_id", sa.String(64), primary_key=True),
        sa.Column("owner", sa.String(64), primary_key=True),
        sa.Column("machine_id", sa.String(64), primary_key=True),
        sa.Column("session", sa.String(128), primary_key=True),
        sa.Column("finished", sa.String(40), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("session_seen")
