from collections import defaultdict

from fastapi import HTTPException, status
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.audit_log import AuditLog
from app.models.episode import Episode, QAStatus
from app.models.qa_annotation import QAAnnotation, QASeverity, QASource
from app.models.user import User, UserRole
from app.schemas.qa import (
    AnomalyCategoryStat,
    BatchStatusTransitionRequest,
    BatchTransitionItemResult,
    BatchTransitionResponse,
    GroupQAStat,
    QAAnalyticsResponse,
    QAAnnotationCreate,
    QAAnnotationPatch,
    RecentQADecisionOut,
    StatusTransitionRequest,
)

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


def _tenant_episode_filter(org_id: str | None, include_legacy: bool):
    if org_id is None:
        return None
    if include_legacy:
        return or_(Episode.org_id == org_id, Episode.org_id.is_(None))
    return Episode.org_id == org_id


async def batch_transition_episodes(
    db: AsyncSession,
    req: BatchStatusTransitionRequest,
    actor: User,
    *,
    org_id: str | None = None,
    include_legacy: bool = True,
) -> BatchTransitionResponse:
    """Batch-transitions multiple tenant-scoped episodes with full audit logging."""
    unique_ids = list(dict.fromkeys(req.episode_ids))
    results: list[BatchTransitionItemResult] = []
    succeeded = 0
    failed = 0

    for ep_id in unique_ids:
        stmt = select(Episode).where(Episode.id == ep_id)
        tenant_clause = _tenant_episode_filter(org_id, include_legacy)
        if tenant_clause is not None:
            stmt = stmt.where(tenant_clause)
        ep = (await db.execute(stmt)).scalar_one_or_none()
        if ep is None:
            failed += 1
            results.append(
                BatchTransitionItemResult(
                    episode_id=ep_id,
                    ok=False,
                    error="轨迹不存在或无权跨租户操作",
                )
            )
            continue

        orig_status = ep.qa_status
        try:
            # Smart 1-click batch UX: auto-claim pending -> in_review before approve/reject
            if (
                req.auto_claim_pending
                and ep.qa_status == QAStatus.PENDING
                and req.target_status in (QAStatus.APPROVED, QAStatus.REJECTED)
            ):
                await transition_episode_status(
                    db,
                    ep.id,
                    StatusTransitionRequest(
                        target_status=QAStatus.IN_REVIEW,
                        expected_current_status=QAStatus.PENDING,
                        reason="批量质检自动认领",
                    ),
                    actor,
                )

            if ep.qa_status == req.target_status:
                succeeded += 1
                results.append(
                    BatchTransitionItemResult(
                        episode_id=ep.id,
                        episode_code=ep.episode_code,
                        ok=True,
                        from_status=orig_status,
                        to_status=ep.qa_status,
                    )
                )
                continue

            updated = await transition_episode_status(
                db,
                ep.id,
                StatusTransitionRequest(
                    target_status=req.target_status,
                    reason=req.reason,
                    rejection_tags=req.rejection_tags,
                ),
                actor,
            )
            succeeded += 1
            results.append(
                BatchTransitionItemResult(
                    episode_id=updated.id,
                    episode_code=updated.episode_code,
                    ok=True,
                    from_status=orig_status,
                    to_status=updated.qa_status,
                )
            )
        except HTTPException as exc:
            failed += 1
            results.append(
                BatchTransitionItemResult(
                    episode_id=ep.id,
                    episode_code=ep.episode_code,
                    ok=False,
                    from_status=orig_status,
                    error=str(exc.detail),
                )
            )

    return BatchTransitionResponse(
        requested=len(unique_ids),
        succeeded=succeeded,
        failed=failed,
        results=results,
    )


def _aggregate_group_stats(
    episodes: list[Episode], key_fn
) -> list[GroupQAStat]:
    buckets: dict[str, list[Episode]] = defaultdict(list)
    for ep in episodes:
        buckets[str(key_fn(ep) or "unknown")].append(ep)

    out: list[GroupQAStat] = []
    for key, eps in buckets.items():
        approved = sum(1 for e in eps if e.qa_status == QAStatus.APPROVED)
        rejected = sum(1 for e in eps if e.qa_status == QAStatus.REJECTED)
        pending = sum(1 for e in eps if e.qa_status == QAStatus.PENDING)
        in_review = sum(1 for e in eps if e.qa_status == QAStatus.IN_REVIEW)
        decided = approved + rejected
        rate = round((approved / decided) * 100.0, 1) if decided > 0 else 0.0
        avg_rmse = round(sum(float(e.tracking_rmse) for e in eps) / len(eps), 4) if eps else 0.0
        out.append(
            GroupQAStat(
                key=key,
                total=len(eps),
                approved=approved,
                rejected=rejected,
                pending=pending,
                in_review=in_review,
                approval_rate_pct=rate,
                avg_rmse=avg_rmse,
            )
        )
    out.sort(key=lambda item: (-item.total, item.key))
    return out


async def get_qa_analytics(
    db: AsyncSession,
    *,
    org_id: str | None = None,
    include_legacy: bool = True,
) -> QAAnalyticsResponse:
    """Computes tenant-scoped QA operational KPIs, anomaly breakdown, and recent audit trail."""
    ep_stmt = select(Episode)
    tenant_clause = _tenant_episode_filter(org_id, include_legacy)
    if tenant_clause is not None:
        ep_stmt = ep_stmt.where(tenant_clause)
    episodes = list((await db.execute(ep_stmt)).scalars().all())
    ep_ids = [e.id for e in episodes]
    ep_code_map = {e.id: e.episode_code for e in episodes}

    status_counts = {
        QAStatus.PENDING.value: 0,
        QAStatus.IN_REVIEW.value: 0,
        QAStatus.APPROVED.value: 0,
        QAStatus.REJECTED.value: 0,
    }
    for ep in episodes:
        status_counts[ep.qa_status.value] = status_counts.get(ep.qa_status.value, 0) + 1

    approved = status_counts[QAStatus.APPROVED.value]
    rejected = status_counts[QAStatus.REJECTED.value]
    decided = approved + rejected
    approval_rate = round((approved / decided) * 100.0, 1) if decided > 0 else 0.0

    total_frames = sum(int(e.num_frames) for e in episodes)
    total_duration = round(sum(float(e.duration_sec) for e in episodes), 2)
    avg_rmse = (
        round(sum(float(e.tracking_rmse) for e in episodes) / len(episodes), 4)
        if episodes
        else 0.0
    )
    total_drops = sum(int(e.drop_frame_count) for e in episodes)
    total_spikes = sum(int(e.velocity_spike_count) for e in episodes)

    # Anomaly distribution across all tenant episodes
    anomaly_by_category: list[AnomalyCategoryStat] = []
    recent_decisions: list[RecentQADecisionOut] = []
    if ep_ids:
        ann_rows = list(
            (await db.execute(select(QAAnnotation).where(QAAnnotation.episode_id.in_(ep_ids))))
            .scalars()
            .all()
        )
        cat_counts: dict[str, list[int]] = {}
        for ann in ann_rows:
            k = ann.category.value
            if k not in cat_counts:
                cat_counts[k] = [0, 0, 0]
            cat_counts[k][0] += 1
            if ann.severity == QASeverity.CRITICAL:
                cat_counts[k][1] += 1
            elif ann.severity == QASeverity.WARNING:
                cat_counts[k][2] += 1
        anomaly_by_category = sorted(
            [
                AnomalyCategoryStat(
                    category=k, count=v[0], error_count=v[1], warning_count=v[2]
                )
                for k, v in cat_counts.items()
            ],
            key=lambda x: (-x.count, x.category),
        )

        audit_stmt = (
            select(AuditLog, User.username)
            .join(User, AuditLog.actor_id == User.id)
            .where(AuditLog.episode_id.in_(ep_ids), AuditLog.action == "status_transition")
            .order_by(AuditLog.created_at.desc())
            .limit(12)
        )
        for log, username in (await db.execute(audit_stmt)).all():
            recent_decisions.append(
                RecentQADecisionOut(
                    id=log.id,
                    episode_id=log.episode_id,
                    episode_code=ep_code_map.get(log.episode_id, log.episode_id[:8]),
                    actor_username=username,
                    from_status=log.from_status,
                    to_status=log.to_status,
                    reason=log.reason,
                    created_at=log.created_at,
                )
            )

    return QAAnalyticsResponse(
        total_episodes=len(episodes),
        total_frames=total_frames,
        total_duration_sec=total_duration,
        status_counts=status_counts,
        approval_rate_pct=approval_rate,
        avg_tracking_rmse=avg_rmse,
        total_drop_frames=total_drops,
        total_velocity_spikes=total_spikes,
        anomaly_by_category=anomaly_by_category,
        by_robot_type=_aggregate_group_stats(episodes, lambda e: e.robot_type),
        by_dataset=_aggregate_group_stats(episodes, lambda e: e.dataset_name),
        recent_decisions=recent_decisions,
    )
