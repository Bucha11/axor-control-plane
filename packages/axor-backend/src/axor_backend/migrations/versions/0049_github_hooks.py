"""GitHub trigger (runner plan B1): a repository connected to a team runner
(github_hooks, keyed by its global hook id like share_links) and each signed
delivery's id, once (github_deliveries).
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0049"
down_revision = "0048"
branch_labels = None
depends_on = None


def upgrade() -> None:
    tables = sa.inspect(op.get_bind()).get_table_names()
    if "github_hooks" not in tables:
        op.create_table(
            "github_hooks",
            sa.Column("hook_id", sa.String(64), primary_key=True),
            sa.Column("org_id", sa.String(64), nullable=False, index=True),
            sa.Column("machine_id", sa.String(64), nullable=False),
            sa.Column("repo", sa.String(200), nullable=False),
            sa.Column("path", sa.String(400), nullable=False),
            sa.Column("secret", sa.String(128), nullable=False),
            sa.Column("created_by", sa.String(255), nullable=False, server_default=""),
            sa.Column("created_ts", sa.String(40), nullable=False),
            sa.Column("rotated_ts", sa.String(40), nullable=True),
            sa.Column("last_ts", sa.String(40), nullable=True),
            sa.Column("last_event", sa.String(64), nullable=True),
        )
    if "github_deliveries" not in tables:
        op.create_table(
            "github_deliveries",
            sa.Column("hook_id", sa.String(64), primary_key=True),
            sa.Column("delivery_id", sa.String(64), primary_key=True),
            sa.Column("ts", sa.String(40), nullable=False, index=True),
        )


def downgrade() -> None:
    op.drop_table("github_deliveries")
    op.drop_table("github_hooks")
