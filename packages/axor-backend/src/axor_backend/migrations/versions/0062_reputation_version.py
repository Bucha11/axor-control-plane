"""A reputation snapshot's version is its sentinel's clock in milliseconds:
past what PostgreSQL's integer holds, so it refused every one of them."""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0062"
down_revision = "0061"
branch_labels = None
depends_on = None


def _to(new: sa.types.TypeEngine, old: sa.types.TypeEngine) -> None:
    # SQLite's integer holds it already
    if op.get_bind().dialect.name == "postgresql":
        op.alter_column("reputation_snapshots", "version", type_=new, existing_type=old,
                        existing_nullable=False)


def upgrade() -> None:
    _to(sa.BigInteger(), sa.Integer())


def downgrade() -> None:
    # none that an integer does not hold: they were never stored before
    op.execute("DELETE FROM reputation_snapshots WHERE version > 2147483647")
    _to(sa.Integer(), sa.BigInteger())
