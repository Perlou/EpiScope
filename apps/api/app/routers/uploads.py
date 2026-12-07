from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import AsyncSessionLocal, get_db
from app.core.security import get_current_user, require_roles
from app.models.upload import IngestJob, UploadSession
from app.models.user import User, UserRole
from app.schemas.pipeline import (
    HfDatasetPresetOut,
    HfImportRequest,
    HfImportResponse,
    IngestJobOut,
    MultipartCompleteResponse,
    MultipartInitRequest,
    MultipartInitResponse,
    MultipartPartResponse,
    UploadSessionOut,
)
from app.services import hf_import_service, quota_service, upload_service

router = APIRouter(tags=["Uploads & Async Ingest"])


@router.post(
    "/uploads/multipart/init",
    response_model=MultipartInitResponse,
    status_code=status.HTTP_201_CREATED,
)
async def init_upload(
    body: MultipartInitRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    actor: Annotated[
        User,
        Depends(
            require_roles(
                UserRole.ADMIN, UserRole.ALGORITHM, UserRole.REVIEWER, scope="ingest:write"
            )
        ),
    ],
) -> MultipartInitResponse:
    await quota_service.enforce_storage_quota(db, actor, incoming_bytes=body.total_size)
    session, deduplicated = await upload_service.init_multipart_upload(db, body, actor)
    uploaded_nums = sorted(int(k) for k in (session.uploaded_parts or {}).keys())
    return MultipartInitResponse(
        upload_id=session.id,
        storage_key=session.storage_key,
        total_parts=session.total_parts,
        chunk_size=session.chunk_size,
        deduplicated=deduplicated,
        uploaded_part_numbers=uploaded_nums,
    )


@router.get("/uploads/multipart/{upload_id}", response_model=UploadSessionOut)
async def get_upload_status(
    upload_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    _user: Annotated[User, Depends(get_current_user)],
) -> UploadSessionOut:
    session = (
        await db.execute(select(UploadSession).where(UploadSession.id == upload_id))
    ).scalar_one_or_none()
    if session is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="上传会话不存在")
    return UploadSessionOut.model_validate(session)


@router.put("/uploads/multipart/{upload_id}/parts/{part_number}", response_model=MultipartPartResponse)
async def put_upload_part(
    upload_id: str,
    part_number: int,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    actor: Annotated[User, Depends(require_roles(UserRole.ADMIN, UserRole.ALGORITHM, UserRole.REVIEWER))],
) -> MultipartPartResponse:
    raw = await request.body()
    if not raw:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="分片内容不能为空")
    session, etag = await upload_service.upload_part(db, upload_id, part_number, raw, actor)
    return MultipartPartResponse(
        upload_id=session.id,
        part_number=part_number,
        etag=etag,
        uploaded_count=len(session.uploaded_parts or {}),
        total_parts=session.total_parts,
    )


@router.post("/uploads/multipart/{upload_id}/complete", response_model=MultipartCompleteResponse)
async def complete_upload(
    upload_id: str,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    actor: Annotated[User, Depends(require_roles(UserRole.ADMIN, UserRole.ALGORITHM, UserRole.REVIEWER))],
) -> MultipartCompleteResponse:
    # Reuse the active DB engine/session factory (works identically in production & pytest overrides)
    session_factory = (
        AsyncSessionLocal
        if db.bind is None
        else db.bind.__class__
    )
    # Build an async_sessionmaker bound to the current request's engine so tests & prod both isolate cleanly
    from sqlalchemy.ext.asyncio import async_sessionmaker

    bound_factory = (
        async_sessionmaker(bind=db.bind, class_=AsyncSession, expire_on_commit=False)
        if db.bind is not None
        else AsyncSessionLocal
    )
    _ = session_factory
    session, job = await upload_service.complete_multipart_upload(
        db, upload_id, actor, background_tasks, session_factory=bound_factory
    )
    return MultipartCompleteResponse(
        upload_id=session.id,
        storage_key=session.storage_key,
        job=IngestJobOut.model_validate(job),
    )


@router.get("/ingest-jobs", response_model=list[IngestJobOut])
async def list_ingest_jobs(
    db: Annotated[AsyncSession, Depends(get_db)],
    _user: Annotated[User, Depends(get_current_user)],
) -> list[IngestJobOut]:
    rows = (
        await db.execute(select(IngestJob).order_by(IngestJob.created_at.desc()).limit(30))
    ).scalars().all()
    return [IngestJobOut.model_validate(r) for r in rows]


@router.get("/ingest-jobs/{job_id}", response_model=IngestJobOut)
async def get_ingest_job(
    job_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    _user: Annotated[User, Depends(get_current_user)],
) -> IngestJobOut:
    job = (await db.execute(select(IngestJob).where(IngestJob.id == job_id))).scalar_one_or_none()
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="入湖任务不存在")
    return IngestJobOut.model_validate(job)


@router.get("/uploads/hf-presets", response_model=list[HfDatasetPresetOut])
async def get_hf_dataset_presets(
    db: Annotated[AsyncSession, Depends(get_db)],
    actor: Annotated[User, Depends(get_current_user)],
) -> list[HfDatasetPresetOut]:
    rows = await hf_import_service.list_hf_presets(db, actor)
    return [HfDatasetPresetOut(**r) for r in rows]


@router.post("/uploads/import-huggingface", response_model=HfImportResponse)
async def import_huggingface_dataset(
    body: HfImportRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    actor: Annotated[
        User,
        Depends(
            require_roles(
                UserRole.ADMIN, UserRole.ALGORITHM, UserRole.REVIEWER, scope="ingest:write"
            )
        ),
    ],
) -> HfImportResponse:
    result = await hf_import_service.import_hf_dataset(
        db,
        actor,
        body.repo,
        count=body.count,
        robot_type_override=body.robot_type,
        fps_override=body.fps,
    )
    return HfImportResponse(**result)
