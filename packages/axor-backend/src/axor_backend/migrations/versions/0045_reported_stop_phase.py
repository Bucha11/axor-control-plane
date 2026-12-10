"""How far a stop has got on a node (reported_state.stop_phase).

running | applied | drained, from the heartbeat. Null until an adapter that
knows the field reports it — the stop status reads null as `unknown`.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0045"
down_revision = "0044"
branch_labels = None
depends_on = None


def upgrade() -> None:
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("reported_state")}
    if "stop_phase" not in cols:
        op.add_column("reported_state", sa.Column("stop_phase", sa.String(16), nullable=True))


def downgrade() -> None:
    op.drop_column("reported_state", "stop_phase")
