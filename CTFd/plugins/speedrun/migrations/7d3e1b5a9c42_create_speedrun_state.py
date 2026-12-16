"""Create speedrun_state table

Revision ID: 7d3e1b5a9c42
Revises:
Create Date: 2026-12-15 00:00:00.000000

"""

import sqlalchemy as sa

from CTFd.plugins.migrations import get_all_tables

# revision identifiers, used by Alembic.
revision = "7d3e1b5a9c42"
down_revision = None
branch_labels = None
depends_on = None


def upgrade(op=None):
    if "speedrun_state" in get_all_tables(op):
        return
    op.create_table(
        "speedrun_state",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("start_at", sa.DateTime(), nullable=True),
        sa.Column("phase", sa.String(length=16), nullable=True),
        sa.Column("wave_index", sa.Integer(), nullable=False),
        sa.Column("current_category", sa.String(length=80), nullable=True),
        sa.Column("upcoming_category", sa.String(length=80), nullable=True),
        sa.Column("phase_started_at", sa.DateTime(), nullable=True),
        sa.Column("phase_ends_at", sa.DateTime(), nullable=True),
        sa.Column("paused_at", sa.DateTime(), nullable=True),
        sa.Column("played", sa.JSON(), nullable=True),
        sa.Column("forced_next", sa.String(length=80), nullable=True),
        sa.Column("spin_started_at", sa.DateTime(), nullable=True),
        sa.Column("spin_category", sa.String(length=80), nullable=True),
        sa.Column("spin_candidates", sa.JSON(), nullable=True),
        sa.Column("pauses", sa.JSON(), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )


def downgrade(op=None):
    if "speedrun_state" in get_all_tables(op):
        op.drop_table("speedrun_state")
