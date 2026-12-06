from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import get_current_user, require_roles
from app.models import User, UserRole
from app.schemas.vision import ByocStorageCreate, ByocStorageOut, ByocTestResponse
from app.services import byoc_service, enterprise_service

router = APIRouter(prefix="/byoc", tags=["BYOC Customer Cloud Storage"])


@router.get("/buckets", response_model=list[ByocStorageOut])
async def list_buckets(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[ByocStorageOut]:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    items = await byoc_service.list_byoc_buckets(db, org.id)
    return [ByocStorageOut.model_validate(b) for b in items]


@router.post("/buckets", response_model=ByocStorageOut, status_code=status.HTTP_201_CREATED)
async def create_bucket(
    req: ByocStorageCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
) -> ByocStorageOut:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    row = await byoc_service.create_byoc_bucket(db, org.id, req)
    return ByocStorageOut.model_validate(row)


@router.post("/buckets/{bucket_id}/test", response_model=ByocTestResponse)
async def test_bucket(
    bucket_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
) -> ByocTestResponse:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    return await byoc_service.test_byoc_bucket(db, org.id, bucket_id)


@router.post("/buckets/{bucket_id}/activate", response_model=ByocStorageOut)
async def activate_bucket(
    bucket_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
) -> ByocStorageOut:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    row = await byoc_service.activate_byoc_bucket(db, org.id, bucket_id)
    return ByocStorageOut.model_validate(row)


@router.post("/buckets/{bucket_id}/presign")
async def presign_bucket_object(
    bucket_id: str,
    object_key: str = Query(..., min_length=1, max_length=512),
    expires_in: int = Query(default=900, ge=60, le=3600),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN, UserRole.ALGORITHM)),
) -> dict[str, str | int]:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    return await byoc_service.presign_byoc_object(db, org.id, bucket_id, object_key, expires_in)


@router.delete("/buckets/{bucket_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_bucket(
    bucket_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
) -> Response:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    await byoc_service.delete_byoc_bucket(db, org.id, bucket_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
