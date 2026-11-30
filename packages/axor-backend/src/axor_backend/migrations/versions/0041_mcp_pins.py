"""MCP tool pinning: the snapshots of MCP servers' tool lists, and which one
each node runs with.

A snapshot is per (workspace, endpoint, server hash), so one operator decision
covers every node that sees the same server listing the same tools. Which
snapshot a node has approved and which it sees now is per (workspace, node,
server) — the proxy enforces its own copy, the plane only shows and relays.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0041"
down_revision = "0040"
branch_labels = None
depends_on = None


def upgrade() -> None:
    tables = sa.inspect(op.get_bind()).get_table_names()
    if "mcp_snapshots" not in tables:
        op.create_table(
            "mcp_snapshots",
            sa.Column("org_id", sa.String(64), primary_key=True),
            sa.Column("endpoint", sa.String(500), primary_key=True),
            sa.Column("server_hash", sa.String(64), primary_key=True),
            sa.Column("tools", sa.Text, nullable=False),
            sa.Column("tool_hashes", sa.Text, nullable=False),
            sa.Column("status", sa.String(20), nullable=False),
            sa.Column("decided_by", sa.String(255), nullable=False, server_default=""),
            sa.Column("decided_ts", sa.String(40), nullable=True),
            sa.Column("first_seen", sa.String(40), nullable=False),
        )
    if "mcp_servers" not in tables:
        op.create_table(
            "mcp_servers",
            sa.Column("org_id", sa.String(64), primary_key=True),
            sa.Column("node_id", sa.String(128), primary_key=True),
            sa.Column("server", sa.String(200), primary_key=True),
            sa.Column("endpoint", sa.String(500), nullable=False),
            sa.Column("seen_hash", sa.String(64), nullable=False),
            sa.Column("approved_endpoint", sa.String(500), nullable=True),
            sa.Column("approved_hash", sa.String(64), nullable=True),
            sa.Column("updated_ts", sa.String(40), nullable=False),
        )


def downgrade() -> None:
    op.drop_table("mcp_servers")
    op.drop_table("mcp_snapshots")
