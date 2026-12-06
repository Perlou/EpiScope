"""Track C & B migration: org_invites table + PostgreSQL pgvector HNSW cosine index.

Revision ID: 0004_track_c_b_invites_and_pgvector
Revises: 0003_security_isolation_and_byoc_kms
Create Date: 2026-12-07
"""

import sqlalchemy as sa

from alembic import op
from app.models import Base

revision = "0004_track_c_b_invites_and_pgvector"
down_revision = "0003_security_isolation_and_byoc_kms"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if "org_invites" in Base.metadata.tables:
        Base.metadata.create_all(
            bind=bind, tables=[Base.metadata.tables["org_invites"]], checkfirst=True
        )

    # Enable native pgvector HNSW index on PostgreSQL 16 (skipped gracefully on SQLite)
    if bind.dialect.name == "postgresql":
        try:
            op.execute(sa.text("CREATE EXTENSION IF NOT EXISTS vector"))
            op.execute(
                sa.text(
                    "ALTER TABLE frame_embeddings ADD COLUMN IF NOT EXISTS embedding_pgvec vector(64)"
                )
            )
            op.execute(
                sa.text(
                    "CREATE INDEX IF NOT EXISTS idx_frame_embeddings_hnsw "
                    "ON frame_embeddings USING hnsw (embedding_pgvec vector_cosine_ops)"
                )
            )
        except Exception:
            # Allow Postgres instances without pgvector extension installed to continue using JSON fallback
            pass


def downgrade() -> None:
    bind = op.get_bind()
    if "org_invites" in Base.metadata.tables:
        Base.metadata.drop_all(
            bind=bind, tables=[Base.metadata.tables["org_invites"]], checkfirst=True
        )
