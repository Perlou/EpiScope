from __future__ import annotations

import hashlib
import math
import shutil
import subprocess
import tempfile
import uuid
from pathlib import Path

from fastapi import BackgroundTasks, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import get_settings
from app.core.database import AsyncSessionLocal
from app.core.storage import storage_client
from app.models.audit_log import AuditLog
from app.models.episode import Episode, QAStatus
from app.models.upload import IngestJob, IngestJobStatus, UploadSession, UploadStatus
from app.models.user import User
from app.schemas.pipeline import MultipartInitRequest
from app.services import quota_service
from app.services.mcap_ingest import MCAP_MAGIC, convert_mcap_bytes_to_parquet
from app.services.precheck_service import run_episode_precheck

DEFAULT_PANDA_JOINTS = [
    "panda_joint1",
    "panda_joint2",
    "panda_joint3",
    "panda_joint4",
    "panda_joint5",
    "panda_joint6",
    "panda_joint7",
    "panda_finger_joint1",
]


def _staging_dir(upload_id: str) -> Path:
    base = get_settings().resolved_local_storage_path / "_multipart_staging" / upload_id
    base.mkdir(parents=True, exist_ok=True)
    return base


async def init_multipart_upload(
    db: AsyncSession,
    req: MultipartInitRequest,
    user: User,
) -> tuple[UploadSession, bool]:
    # 1. Check SHA-256 deduplication against previously completed uploads
    if req.sha256:
        dup_res = await db.execute(
            select(UploadSession)
            .where(
                UploadSession.sha256 == req.sha256,
                UploadSession.status == UploadStatus.COMPLETED,
            )
            .order_by(UploadSession.created_at.desc())
            .limit(1)
        )
        dup = dup_res.scalar_one_or_none()
        if dup is not None:
            ep_code = req.episode_code or f"EP-UP-{uuid.uuid4().hex[:6].upper()}"
            session = UploadSession(
                user_id=user.id,
                filename=req.filename,
                content_type=req.content_type,
                total_size=req.total_size,
                chunk_size=req.chunk_size,
                total_parts=1,
                uploaded_parts={"1": {"etag": "dedup", "size": req.total_size}},
                sha256=req.sha256,
                storage_key=dup.storage_key,
                status=UploadStatus.UPLOADING,
                ingest_metadata={
                    "episode_code": ep_code,
                    "dataset_name": req.dataset_name,
                    "robot_type": req.robot_type,
                    "task_name": req.task_name,
                    "fps": req.fps,
                    "attach_to_episode_id": req.attach_to_episode_id,
                    "camera_name": req.camera_name,
                    "deduplicated": True,
                },
            )
            db.add(session)
            await db.commit()
            await db.refresh(session)
            return session, True

    total_parts = max(math.ceil(req.total_size / req.chunk_size), 1)
    ep_code = req.episode_code or f"EP-UP-{uuid.uuid4().hex[:6].upper()}"
    safe_name = Path(req.filename).name
    storage_key = f"uploads/{ep_code}/{uuid.uuid4().hex[:8]}_{safe_name}"

    session = UploadSession(
        user_id=user.id,
        filename=safe_name,
        content_type=req.content_type,
        total_size=req.total_size,
        chunk_size=req.chunk_size,
        total_parts=total_parts,
        uploaded_parts={},
        sha256=req.sha256,
        storage_key=storage_key,
        status=UploadStatus.UPLOADING,
        ingest_metadata={
            "episode_code": ep_code,
            "dataset_name": req.dataset_name,
            "robot_type": req.robot_type,
            "task_name": req.task_name,
            "fps": req.fps,
            "attach_to_episode_id": req.attach_to_episode_id,
            "camera_name": req.camera_name,
            "deduplicated": False,
        },
    )
    db.add(session)
    await db.commit()
    await db.refresh(session)
    return session, False


async def upload_part(
    db: AsyncSession,
    upload_id: str,
    part_number: int,
    data: bytes,
    user: User,
) -> tuple[UploadSession, str]:
    res = await db.execute(select(UploadSession).where(UploadSession.id == upload_id))
    session = res.scalar_one_or_none()
    if session is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="上传会话不存在")
    if session.user_id != user.id and user.role.value != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="无权操作他人上传会话")
    if session.status != UploadStatus.UPLOADING:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="上传会话已结束")
    if part_number < 1 or part_number > session.total_parts:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"分片编号越界: {part_number} (有效 1..{session.total_parts})",
        )

    part_path = _staging_dir(upload_id) / f"part_{part_number:05d}.bin"
    part_path.write_bytes(data)
    etag = hashlib.md5(data).hexdigest()

    parts = dict(session.uploaded_parts or {})
    parts[str(part_number)] = {"etag": etag, "size": len(data)}
    session.uploaded_parts = parts
    await db.commit()
    await db.refresh(session)
    return session, etag


def _transcode_mp4_short_gop(raw_bytes: bytes) -> bytes:
    if shutil.which("ffmpeg") is None:
        return raw_bytes
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp) / "in.mp4"
        dst = Path(tmp) / "out.mp4"
        src.write_bytes(raw_bytes)
        cmd = [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-i",
            str(src),
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-pix_fmt",
            "yuv420p",
            "-g",
            "15",
            "-keyint_min",
            "15",
            "-sc_threshold",
            "0",
            "-movflags",
            "+faststart",
            str(dst),
        ]
        try:
            subprocess.run(cmd, check=True, timeout=60)
            return dst.read_bytes()
        except Exception:
            return raw_bytes


async def run_ingest_pipeline_job(
    job_id: str,
    session_factory: async_sessionmaker[AsyncSession] = AsyncSessionLocal,
) -> None:
    """Async background worker executing staged ingestion: parsing -> transcoding -> prechecking -> ready."""
    async with session_factory() as db:
        job = (await db.execute(select(IngestJob).where(IngestJob.id == job_id))).scalar_one_or_none()
        if job is None or job.status == IngestJobStatus.READY:
            return
        upload = (
            await db.execute(select(UploadSession).where(UploadSession.id == job.upload_session_id))
        ).scalar_one_or_none()
        if upload is None:
            job.status = IngestJobStatus.FAILED
            job.error_message = "关联上传会话丢失"
            await db.commit()
            return

        meta = upload.ingest_metadata or {}
        try:
            job.status = IngestJobStatus.PARSING
            job.progress_pct = 25
            job.stage_message = f"正在校验对象与解析格式 ({upload.filename})"
            await db.commit()

            lower_name = upload.filename.lower()
            raw_bytes = storage_client.get_bytes(upload.storage_key)

            # Case A: Attaching MP4 video to an existing Episode
            if lower_name.endswith(".mp4") and meta.get("attach_to_episode_id"):
                job.status = IngestJobStatus.TRANSCODING
                job.progress_pct = 55
                job.stage_message = "正在执行短 GOP (keyint=15) + faststart 流式优化"
                await db.commit()

                opt_bytes = _transcode_mp4_short_gop(raw_bytes)
                storage_client.put_bytes(upload.storage_key, opt_bytes, content_type="video/mp4")

                ep = (
                    await db.execute(
                        select(Episode).where(Episode.id == meta["attach_to_episode_id"])
                    )
                ).scalar_one_or_none()
                if ep is None:
                    raise ValueError("目标 Episode 不存在")

                cam_name = meta.get("camera_name") or "top"
                vkeys = dict(ep.video_keys or {})
                vkeys[cam_name] = upload.storage_key
                ep.video_keys = vkeys
                job.episode_id = ep.id
                job.status = IngestJobStatus.READY
                job.progress_pct = 100
                job.stage_message = f"视频已优化并挂载至 {ep.episode_code} ({cam_name})"
                await db.commit()
                return

            # Case B: Parquet or ROS 2 `.mcap` Episode ingestion + PyArrow precheck
            is_mcap = lower_name.endswith(".mcap") or raw_bytes.startswith(MCAP_MAGIC)
            if not lower_name.endswith(".parquet") and not is_mcap:
                raise ValueError(
                    "云端自动入湖当前支持 .parquet / .mcap 轨迹文件或挂载 .mp4 相机视频"
                )

            parquet_storage_key = upload.storage_key
            detected_joints = list(DEFAULT_PANDA_JOINTS)
            detected_fps = float(meta.get("fps") or 30.0)
            detected_robot = str(meta.get("robot_type") or "franka_panda")
            extra_meta: dict[str, object] = {}

            if is_mcap:
                job.status = IngestJobStatus.TRANSCODING
                job.progress_pct = 50
                job.stage_message = "正在解析 ROS 2 MCAP 二进制流并归一化为 LeRobot v2 Parquet"
                await db.commit()

                conv = convert_mcap_bytes_to_parquet(raw_bytes, fps_hint=detected_fps)
                parquet_storage_key = f"{upload.storage_key}.parquet"
                storage_client.put_bytes(
                    parquet_storage_key,
                    conv.parquet_bytes,
                    content_type="application/octet-stream",
                )
                detected_joints = conv.joint_names
                detected_fps = conv.fps
                if conv.dof >= 14 and detected_robot == "franka_panda":
                    detected_robot = "aloha_bimanual"
                extra_meta = {
                    "source_format": "mcap",
                    "raw_mcap_key": upload.storage_key,
                    "mcap_topics": conv.topics,
                    "dof": conv.dof,
                }

            job.status = IngestJobStatus.PRECHECKING
            job.progress_pct = 75
            job.stage_message = "正在执行 PyArrow 帧级自动预检（掉帧 / 速度突变 / RMSE）"
            await db.commit()

            ep_code = str(meta.get("episode_code") or job.episode_code)
            existing = (
                await db.execute(select(Episode).where(Episode.episode_code == ep_code))
            ).scalar_one_or_none()
            if existing is not None:
                ep_code = f"{ep_code}-{uuid.uuid4().hex[:4].upper()}"
                job.episode_code = ep_code

            user = (await db.execute(select(User).where(User.id == job.user_id))).scalar_one()
            primary_org = await quota_service.resolve_user_primary_org(db, user)

            urdf_key = (
                "/robots/aloha/aloha_bimanual.urdf"
                if "aloha" in detected_robot.lower()
                else "/robots/panda/panda_primitive.urdf"
            )

            ep = Episode(
                org_id=primary_org.id,
                episode_code=ep_code,
                dataset_name=str(meta.get("dataset_name") or "episcope/uploaded"),
                robot_type=detected_robot,
                task_name=str(meta.get("task_name") or upload.filename),
                fps=detected_fps,
                num_frames=0,
                duration_sec=0.0,
                parquet_key=parquet_storage_key,
                video_keys={},
                urdf_key=urdf_key,
                joint_names=detected_joints,
                qa_status=QAStatus.PENDING,
                metadata_json={
                    "source": "live_mcap_ingest" if is_mcap else "multipart_upload",
                    "upload_id": upload.id,
                    "original_filename": upload.filename,
                    **extra_meta,
                },
            )
            db.add(ep)
            await db.flush()
            await run_episode_precheck(db, ep)

            db.add(
                AuditLog(
                    episode_id=ep.id,
                    actor_id=user.id,
                    actor_role=user.role,
                    action="episode_ingest",
                    from_status=None,
                    to_status=QAStatus.PENDING,
                    reason=f"分片上传自动入湖 ({upload.filename})",
                    payload_json={"upload_id": upload.id, "job_id": job.id},
                )
            )

            job.episode_id = ep.id
            job.status = IngestJobStatus.READY
            job.progress_pct = 100
            job.stage_message = (
                f"入湖完成：{ep.episode_code}（{ep.num_frames} 帧，掉帧 {ep.drop_frame_count}，"
                f"RMSE {ep.tracking_rmse:.4f} rad）"
            )
            await db.commit()
        except Exception as exc:
            await db.rollback()
            async with session_factory() as err_db:
                err_job = (
                    await err_db.execute(select(IngestJob).where(IngestJob.id == job_id))
                ).scalar_one_or_none()
                if err_job is not None:
                    err_job.status = IngestJobStatus.FAILED
                    err_job.error_message = str(exc)
                    err_job.stage_message = f"入湖失败: {exc}"
                    await err_db.commit()


async def complete_multipart_upload(
    db: AsyncSession,
    upload_id: str,
    user: User,
    background_tasks: BackgroundTasks,
    session_factory: async_sessionmaker[AsyncSession] = AsyncSessionLocal,
) -> tuple[UploadSession, IngestJob]:
    res = await db.execute(select(UploadSession).where(UploadSession.id == upload_id))
    session = res.scalar_one_or_none()
    if session is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="上传会话不存在")
    if session.user_id != user.id and user.role.value != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="无权完成他人上传会话")
    if session.status == UploadStatus.COMPLETED:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="该上传会话已完成")

    meta = session.ingest_metadata or {}
    is_dedup = bool(meta.get("deduplicated"))

    if not is_dedup:
        uploaded = session.uploaded_parts or {}
        missing = [p for p in range(1, session.total_parts + 1) if str(p) not in uploaded]
        if missing:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"尚有分片未上传完成: {missing[:5]}",
            )

        staging = _staging_dir(upload_id)
        chunks: list[bytes] = []
        hasher = hashlib.sha256()
        for p_num in range(1, session.total_parts + 1):
            data = (staging / f"part_{p_num:05d}.bin").read_bytes()
            hasher.update(data)
            chunks.append(data)

        merged = b"".join(chunks)
        if not session.sha256:
            session.sha256 = hasher.hexdigest()

        storage_client.put_bytes(session.storage_key, merged, content_type=session.content_type)
        shutil.rmtree(staging, ignore_errors=True)

    session.status = UploadStatus.COMPLETED
    ep_code = str(meta.get("episode_code") or f"EP-UP-{uuid.uuid4().hex[:6].upper()}")

    job = IngestJob(
        upload_session_id=session.id,
        user_id=user.id,
        episode_code=ep_code,
        status=IngestJobStatus.QUEUED,
        progress_pct=10,
        stage_message="分片合并完成，已进入异步入湖队列",
    )
    db.add(job)
    await db.commit()
    await db.refresh(session)
    await db.refresh(job)

    background_tasks.add_task(run_ingest_pipeline_job, job.id, session_factory)
    return session, job
