"""Push devices: a person's browser (or app) that takes Web Push notifications.

docs/push-v0.1.md. One row per subscription a browser handed out: whose it is
(the same owner a machine has), the push service endpoint and the keys the
payload is encrypted to, which topics it wants, and — when the browser is
paired with a laptop — its remote-session device id, so the laptop's sealed
session notifications reach exactly the browsers that can open them.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0042"
down_revision = "0041"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "push_devices" in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        "push_devices",
        sa.Column("org_id", sa.String(64), primary_key=True),
        sa.Column("device_id", sa.String(40), primary_key=True),
        sa.Column("owner", sa.String(64), nullable=False, server_default=""),
        sa.Column("email", sa.String(255), nullable=False, server_default=""),
        sa.Column("endpoint", sa.Text, nullable=False),
        sa.Column("p256dh", sa.String(128), nullable=False),
        sa.Column("auth", sa.String(64), nullable=False),
        sa.Column("label", sa.String(60), nullable=False, server_default=""),
        sa.Column("remote_device", sa.String(40), nullable=True),
        sa.Column("topics", sa.Text, nullable=False,
                  server_default='["sessions","agents","prod"]'),
        sa.Column("created_ts", sa.String(40), nullable=False),
        sa.Column("last_ok_ts", sa.String(40), nullable=True),
    )


def downgrade() -> None:
    op.drop_table("push_devices")
