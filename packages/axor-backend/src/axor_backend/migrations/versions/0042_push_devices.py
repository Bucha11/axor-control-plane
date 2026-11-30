"""Push devices: a person's browser (or app) that takes Web Push notifications.

docs/push-v0.1.md. One row per subscription a browser handed out: whose it is
(the same owner a machine has), the push service endpoint and the keys the
payload is encrypted to, which topics it wants, and — when the browser is
paired with a laptop — its remote-session device id, so the laptop's sealed
session notifications reach exactly the browsers that can open them.

And whether a machine's `axor-wrap host` encrypts (machines.sealed): null until
it says, then kept across a restart of the plane — once sealed, the plane takes
nothing from it in the clear again.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0042"
down_revision = "0041"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspect = sa.inspect(op.get_bind())
    if "sealed" not in {c["name"] for c in inspect.get_columns("machines")}:
        op.add_column("machines", sa.Column("sealed", sa.Boolean, nullable=True))
    if "push_devices" in inspect.get_table_names():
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
        # one row per subscription: a second person registering the same
        # endpoint must not take it over
        sa.UniqueConstraint("org_id", "endpoint", name="uq_push_devices_endpoint"),
    )


def downgrade() -> None:
    op.drop_table("push_devices")
    op.drop_column("machines", "sealed")
