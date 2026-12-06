"""EpiScope 2.0 enterprise schema upgrade (M2-M4).

Creates all v2.0 tables idempotently (checkfirst=True):
- M2: upload_sessions, ingest_jobs, timeline_events, dataset_versions, dataset_version_items
- M3: organizations, org_members, projects, devices, api_keys, usage_records
- M4: vlm_qa_jobs, frame_embeddings, byoc_storage_configs

Revision ID: 0002_enterprise_v2_schema
Revises: 0001_initial_schema
Create Date: 2026-12-06
"""

from alembic import op
from app.models import Base

revision = "0002_enterprise_v2_schema"
down_revision = "0001_initial_schema"
branch_labels = None
depends_on = None

V2_TABLES = [
    "upload_sessions",
    "ingest_jobs",
    "timeline_events",
    "dataset_versions",
    "dataset_version_items",
    "organizations",
    "org_members",
    "projects",
    "devices",
    "api_keys",
    "usage_records",
    "vlm_qa_jobs",
    "frame_embeddings",
    "byoc_storage_configs",
]


def upgrade() -> None:
    bind = op.get_bind()
    tables = [Base.metadata.tables[name] for name in V2_TABLES if name in Base.metadata.tables]
    Base.metadata.create_all(bind=bind, tables=tables, checkfirst=True)


def downgrade() -> None:
    bind = op.get_bind()
    tables = [
        Base.metadata.tables[name]
        for name in reversed(V2_TABLES)
        if name in Base.metadata.tables
    ]
    Base.metadata.drop_all(bind=bind, tables=tables, checkfirst=True)
