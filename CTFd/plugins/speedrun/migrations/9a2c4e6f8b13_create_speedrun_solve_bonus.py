"""Create speedrun_solve_bonus table

Revision ID: 9a2c4e6f8b13
Revises: 7d3e1b5a9c42
Create Date: 2026-12-15 12:00:00.000000

"""

import sqlalchemy as sa

from CTFd.plugins.migrations import get_all_tables

# revision identifiers, used by Alembic.
revision = "9a2c4e6f8b13"
down_revision = "7d3e1b5a9c42"
branch_labels = None
depends_on = None


def upgrade(op=None):
    if "speedrun_solve_bonus" in get_all_tables(op):
        return
    op.create_table(
        "speedrun_solve_bonus",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("challenge_id", sa.Integer(), nullable=False),
        sa.Column("rank", sa.Integer(), nullable=False),
        sa.Column("account_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=True),
        sa.Column("team_id", sa.Integer(), nullable=True),
        sa.Column("award_id", sa.Integer(), nullable=True),
        sa.Column("value", sa.Integer(), nullable=False),
        sa.Column("date", sa.DateTime(), nullable=True),
        sa.ForeignKeyConstraint(
            ["challenge_id"], ["challenges.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["team_id"], ["teams.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["award_id"], ["awards.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("challenge_id", "rank"),
        sa.UniqueConstraint("challenge_id", "account_id"),
    )


def downgrade(op=None):
    if "speedrun_solve_bonus" in get_all_tables(op):
        op.drop_table("speedrun_solve_bonus")
