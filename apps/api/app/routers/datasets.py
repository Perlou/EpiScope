from typing import Annotated

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import require_roles, require_scope
from app.models.user import User, UserRole
from app.schemas.pipeline import (
    DatasetVersionCreate,
    DatasetVersionDetailOut,
    DatasetVersionDiffResponse,
    DatasetVersionItemOut,
    DatasetVersionOut,
)
from app.services import dataset_service

router = APIRouter(prefix="/datasets/versions", tags=["Dataset Versioning"])


@router.get("", response_model=list[DatasetVersionOut])
async def list_versions(
    db: Annotated[AsyncSession, Depends(get_db)],
    _user: Annotated[User, Depends(require_scope("datasets:read"))],
) -> list[DatasetVersionOut]:
    rows = await dataset_service.list_dataset_versions(db)
    return [DatasetVersionOut.model_validate(r) for r in rows]


@router.post("", response_model=DatasetVersionDetailOut, status_code=status.HTTP_201_CREATED)
async def create_version(
    body: DatasetVersionCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    actor: Annotated[
        User,
        Depends(
            require_roles(
                UserRole.ADMIN, UserRole.ALGORITHM, UserRole.REVIEWER, scope="ingest:write"
            )
        ),
    ],
) -> DatasetVersionDetailOut:
    ver, items = await dataset_service.create_dataset_version(db, body, actor)
    out = DatasetVersionOut.model_validate(ver).model_dump()
    out["items"] = [DatasetVersionItemOut.model_validate(i) for i in items]
    return DatasetVersionDetailOut(**out)


@router.get("/diff", response_model=DatasetVersionDiffResponse)
async def diff_versions(
    db: Annotated[AsyncSession, Depends(get_db)],
    _user: Annotated[User, Depends(require_scope("datasets:read"))],
    base_id: str = Query(...),
    target_id: str = Query(...),
) -> DatasetVersionDiffResponse:
    return await dataset_service.diff_dataset_versions(db, base_id, target_id)


@router.get("/{version_id}", response_model=DatasetVersionDetailOut)
async def get_version_detail(
    version_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    _user: Annotated[User, Depends(require_scope("datasets:read"))],
) -> DatasetVersionDetailOut:
    ver, items = await dataset_service.get_dataset_version_detail(db, version_id)
    out = DatasetVersionOut.model_validate(ver).model_dump()
    out["items"] = [DatasetVersionItemOut.model_validate(i) for i in items]
    return DatasetVersionDetailOut(**out)
