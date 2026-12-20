"""The hosted swarm controller's state (swarms.py): one document per swarm."""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0060"
down_revision = "0059"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "swarms" in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        "swarms",
        sa.Column("org_id", sa.String(64), primary_key=True),
        sa.Column("swarm", sa.String(64), primary_key=True),
        sa.Column("updated_ts", sa.String(40), nullable=False),
        sa.Column("doc", sa.Text, nullable=False),
    )


def downgrade() -> None:
    op.drop_table("swarms")
