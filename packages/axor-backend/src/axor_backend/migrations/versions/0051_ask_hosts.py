"""An outside-text ask names the hosts its session read pages from
(coding_asks.hosts): repeated refusals from one host suggest trusting it."""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0051"
down_revision = "0050"
branch_labels = None
depends_on = None


def upgrade() -> None:
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("coding_asks")}
    if "hosts" not in cols:
        op.add_column("coding_asks", sa.Column("hosts", sa.Text(), nullable=False,
                                               server_default="[]"))


def downgrade() -> None:
    op.drop_column("coding_asks", "hosts")
