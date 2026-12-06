"""EpiScope 2.0 security hardening: multi-tenant org_id columns & BYOC encrypted credentials.

Revision ID: 0003_security_isolation_and_byoc_kms
Revises: 0002_enterprise_v2_schema
Create Date: 2026-12-06
"""

import sqlalchemy as sa

from alembic import op

revision = "0003_security_isolation_and_byoc_kms"
down_revision = "0002_enterprise_v2_schema"
branch_labels = None
depends_on = None


def _has_column(inspector: sa.Inspector, table: str, col: str) -> bool:
    return any(c["name"] == col for c in inspector.get_columns(table))


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())

    if "episodes" in tables and not _has_column(insp, "episodes", "org_id"):
        op.add_column("episodes", sa.Column("org_id", sa.String(36), nullable=True))
    if "dataset_versions" in tables and not _has_column(insp, "dataset_versions", "org_id"):
        op.add_column("dataset_versions", sa.Column("org_id", sa.String(36), nullable=True))
    if "byoc_storage_configs" in tables and not _has_column(
        insp, "byoc_storage_configs", "encrypted_credentials"
    ):
        op.add_column(
            "byoc_storage_configs", sa.Column("encrypted_credentials", sa.Text(), nullable=True)
        )


def downgrade() -> None:
    op.drop_column("byoc_storage_configs", "encrypted_credentials")
    op.drop_column("dataset_versions", "org_id")
    op.drop_column("episodes", "org_id")
