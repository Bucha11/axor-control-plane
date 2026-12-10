"""Mass swarms (docs/swarm-fleet-v0.1.md): the signed spec and the latest state
the swarm controller reported."""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0046"
down_revision = "0045"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "swarms" in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        "swarms",
        sa.Column("org_id", sa.String(64), primary_key=True),
        sa.Column("swarm", sa.String(64), primary_key=True),
        sa.Column("spec_version", sa.Integer, nullable=False),
        sa.Column("spec", sa.Text, nullable=False),
        sa.Column("state", sa.Text, nullable=True),
        sa.Column("updated_ts", sa.String(40), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("swarms")
