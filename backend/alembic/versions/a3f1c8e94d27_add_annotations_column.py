"""add annotations column

Revision ID: a3f1c8e94d27
Revises: 511881ed0862
Create Date: 2026-04-14 00:00:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa


revision: str = 'a3f1c8e94d27'
down_revision: Union[str, None] = '511881ed0862'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('trades', sa.Column('annotations', sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column('trades', 'annotations')
