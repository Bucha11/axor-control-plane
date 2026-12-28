"""The person's own tools (docs/outside-tools-v0.1.md): what a machine's
heartbeat says of Orca, bb, Gnomish, Legion and its command engines
(machines ``tools``, a JSON list, the last one said), and which of them started
a coding session (node_profiles ``launcher``: "orca", "bb", … or "")."""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0063"
down_revision = "0062"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if "tools" not in {c["name"] for c in sa.inspect(bind).get_columns("machines")}:
        op.add_column("machines", sa.Column("tools", sa.Text(), nullable=True))
    if "launcher" not in {c["name"] for c in sa.inspect(bind).get_columns("node_profiles")}:
        op.add_column("node_profiles", sa.Column("launcher", sa.String(16), nullable=False,
                                                 server_default=""))


def downgrade() -> None:
    op.drop_column("node_profiles", "launcher")
    op.drop_column("machines", "tools")
