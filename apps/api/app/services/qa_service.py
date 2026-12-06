from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.audit_log import AuditLog
from app.models.episode import Episode, QAStatus
from app.models.qa_annotation import QAAnnotation, QASource
from app.models.user import User, UserRole
from app.schemas.qa import QAAnnotationCreate, QAAnnotationPatch, StatusTransitionRequest

ALLOWED_TRANSITIONS: dict[QAStatus, dict[QAStatus, set[UserRole]]] = {
    QAStatus.PENDING: {
        QAStatus.IN_REVIEW: {UserRole.ADMIN, UserRole.REVIEWER},
    },
    QAStatus.IN_REVIEW: {
        QAStatus.APPROVED: {UserRole.ADMIN, UserRole.REVIEWER},
        QAStatus.REJECTED: {UserRole.ADMIN, UserRole.REVIEWER},
    },
    QAStatus.REJECTED: {
        QAStatus.IN_REVIEW: {UserRole.ADMIN, UserRole.REVIEWER},
    },
    QAStatus.APPROVED: {
        QAStatus.IN_REVIEW: {UserRole.ADMIN},
    },
}


async def transition_episode_status(
    db: AsyncSession,
    episode_id: str,
    req: StatusTransitionRequest,
    actor: User,
) -> Episode:
    stmt = select(Episode).where(Episode.id == episode_id)
    # Row-level FOR UPDATE lock on PostgreSQL (SQLite handles transaction locking natively)
    if db.bind and db.bind.dialect.name == "postgresql":
        stmt = stmt.with_for_update()

    result = await db.execute(stmt)
    episode = result.scalar_one_or_none()
    if episode is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Episode 不存在")

    # Optimistic concurrency lock to prevent dual-reviewer overwrite
    if (
        req.expected_current_status is not None
        and episode.qa_status != req.expected_current_status
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"状态并发冲突：当前状态已变更为 '{episode.qa_status.value}'，"
                f"与预期 '{req.expected_current_status.value}' 不一致，请刷新后重试"
            ),
        )

    current = episode.qa_status
    target = req.target_status
    allowed_targets = ALLOWED_TRANSITIONS.get(current, {})

    if target not in allowed_targets:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"非法状态迁移：不允许从 '{current.value}' 直接流转到 '{target.value}'",
        )

    allowed_roles = allowed_targets[target]
    if actor.role not in allowed_roles:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                f"权限不足：角色 '{actor.role.value}' 无权执行 "
                f"'{current.value} -> {target.value}'"
            ),
        )

    needs_reason = target == QAStatus.REJECTED or (
        current == QAStatus.APPROVED and target == QAStatus.IN_REVIEW
    )
    if needs_reason and not req.reason.strip() and not req.rejection_tags:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="驳回或撤回已通过工单时必须填写原因说明或选择驳回标签",
        )

    episode.qa_status = target
    if target == QAStatus.IN_REVIEW:
        episode.assigned_reviewer_id = actor.id

    audit = AuditLog(
        episode_id=episode.id,
        actor_id=actor.id,
        actor_role=actor.role,
        action="status_transition",
        from_status=current,
        to_status=target,
        reason=req.reason.strip(),
        payload_json={"rejection_tags": req.rejection_tags},
    )
    db.add(audit)
    await db.commit()
    await db.refresh(episode)
    return episode


async def list_annotations(db: AsyncSession, episode_id: str) -> list[QAAnnotation]:
    stmt = (
        select(QAAnnotation)
        .where(QAAnnotation.episode_id == episode_id)
        .order_by(QAAnnotation.start_time_sec.asc(), QAAnnotation.created_at.asc())
    )
    res = await db.execute(stmt)
    return list(res.scalars().all())


async def create_human_annotation(
    db: AsyncSession,
    episode_id: str,
    req: QAAnnotationCreate,
    actor: User,
) -> QAAnnotation:
    ep_res = await db.execute(select(Episode).where(Episode.id == episode_id))
    episode = ep_res.scalar_one_or_none()
    if episode is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Episode 不存在")

    ann = QAAnnotation(
        episode_id=episode_id,
        author_id=actor.id,
        start_time_sec=req.start_time_sec,
        end_time_sec=req.end_time_sec,
        frame_index=req.frame_index,
        category=req.category,
        severity=req.severity,
        joint_name=req.joint_name,
        metric_value=req.metric_value,
        comment=req.comment.strip(),
        source=QASource.HUMAN,
        is_resolved=False,
    )
    db.add(ann)
    db.add(
        AuditLog(
            episode_id=episode_id,
            actor_id=actor.id,
            actor_role=actor.role,
            action="annotation_create",
            from_status=episode.qa_status,
            to_status=episode.qa_status,
            reason=req.comment.strip()[:200],
            payload_json={
                "category": req.category.value,
                "start_time_sec": req.start_time_sec,
                "joint_name": req.joint_name,
            },
        )
    )
    await db.commit()
    await db.refresh(ann)
    return ann


async def patch_annotation(
    db: AsyncSession,
    annotation_id: str,
    req: QAAnnotationPatch,
) -> QAAnnotation:
    res = await db.execute(select(QAAnnotation).where(QAAnnotation.id == annotation_id))
    ann = res.scalar_one_or_none()
    if ann is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="标注不存在")
    if req.is_resolved is not None:
        ann.is_resolved = req.is_resolved
    if req.comment is not None:
        ann.comment = req.comment.strip()
    await db.commit()
    await db.refresh(ann)
    return ann


async def list_audit_logs(db: AsyncSession, episode_id: str) -> list[tuple[AuditLog, str]]:
    stmt = (
        select(AuditLog, User.username)
        .join(User, AuditLog.actor_id == User.id)
        .where(AuditLog.episode_id == episode_id)
        .order_by(AuditLog.created_at.desc())
    )
    res = await db.execute(stmt)
    return list(res.all())
