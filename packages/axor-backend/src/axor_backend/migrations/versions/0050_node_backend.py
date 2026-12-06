"""A coding session's backend (node_profiles.backend): the provider and model
Claude Code really talks to when it is not Anthropic's ("DeepSeek ·
deepseek-flash"), as its sidecar says it. Empty for Anthropic's own.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0050"
down_revision = "0049"
branch_labels = None
depends_on = None


def upgrade() -> None:
    have = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("node_profiles")}
    if "backend" not in have:
        op.add_column("node_profiles", sa.Column("backend", sa.String(100), nullable=False,
                                                 server_default=""))


def downgrade() -> None:
    op.drop_column("node_profiles", "backend")
