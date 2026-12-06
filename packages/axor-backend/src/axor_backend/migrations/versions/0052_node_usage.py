"""What a coding session spent and where its data went (node_profiles):
the provider Claude Code talks to (``provider``: axor-wrap's preset id,
``anthropic``, ``custom``), that provider's region (``region``: cn / global /
local, "" unknown — the data-residency label), the agent's own session id
(``session``) and its token usage per model (``usage``), as its sidecar reads
it from the transcript. The plane prices it from its catalog when shown.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0052"
down_revision = "0051"
branch_labels = None
depends_on = None

_JSON = sa.JSON().with_variant(JSONB(), "postgresql")


def upgrade() -> None:
    have = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("node_profiles")}
    for name, column in (
            ("provider", sa.Column("provider", sa.String(40), nullable=False, server_default="")),
            ("region", sa.Column("region", sa.String(10), nullable=False, server_default="")),
            ("session", sa.Column("session", sa.String(128), nullable=False, server_default="")),
            ("usage", sa.Column("usage", _JSON, nullable=True))):
        if name not in have:
            op.add_column("node_profiles", column)


def downgrade() -> None:
    for name in ("usage", "session", "region", "provider"):
        op.drop_column("node_profiles", name)
