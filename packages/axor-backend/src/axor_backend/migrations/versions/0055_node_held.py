"""What a device paired with the laptop did to a coding session (node_profiles
``held``): paused, stopped, a calls limit — said by the laptop's host after it
carried out the device's sealed command (routers/remote_api, ``control``
frames). Kept apart from the node's desired state: that state is what an
operator signed, and the sidecar refuses a snapshot with a key nobody signed.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0055"
down_revision = "0054"
branch_labels = None
depends_on = None

_JSON = sa.JSON().with_variant(JSONB(), "postgresql")


def upgrade() -> None:
    have = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("node_profiles")}
    if "held" not in have:
        op.add_column("node_profiles", sa.Column("held", _JSON, nullable=True))


def downgrade() -> None:
    op.drop_column("node_profiles", "held")
