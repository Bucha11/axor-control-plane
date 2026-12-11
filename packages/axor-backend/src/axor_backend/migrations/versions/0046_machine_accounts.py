"""A machine's agent accounts (machines.accounts, a JSON list its heartbeat
says: each Claude Code config folder, each Codex home — id, agent, suggested
name) and what its owner set for them in the console (machines.account_settings,
a JSON object: names, colours, the default account, folders per account).

Null until said / set.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0046"
down_revision = "0045"
branch_labels = None
depends_on = None


def upgrade() -> None:
    have = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("machines")}
    if "accounts" not in have:
        op.add_column("machines", sa.Column("accounts", sa.Text, nullable=True))
    if "account_settings" not in have:
        op.add_column("machines", sa.Column("account_settings", sa.Text, nullable=True))


def downgrade() -> None:
    op.drop_column("machines", "account_settings")
    op.drop_column("machines", "accounts")
