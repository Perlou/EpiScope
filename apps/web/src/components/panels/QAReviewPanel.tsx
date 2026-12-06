import { useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  Flag,
  History,
  Lock,
  Plus,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { masterClock } from '@/core/MasterClock';
import type { QAStatus } from '@/services/apiClient';
import { useAuthStore } from '@/store/useAuthStore';
import { useEpisodeStore } from '@/store/useEpisodeStore';
import type { AnomalyCategory, AnomalySeverity } from '@/workers/types';

const STATUS_ZH: Record<QAStatus, string> = {
  pending: '待复核',
  in_review: '复核中',
  approved: '已通过',
  rejected: '已驳回',
};

const ROLE_ZH: Record<string, string> = {
  admin: '管理员',
  reviewer: '质检员',
  algorithm: '算法',
};

const REJECTION_TAGS = [
  { id: 'frame_drop', label: '严重掉帧' },
  { id: 'tracking_drift', label: '跟踪偏移' },
  { id: 'camera_blur', label: '画面模糊' },
  { id: 'collision', label: '机械碰撞' },
  { id: 'task_incomplete', label: '任务未完成' },
];

const CATEGORY_OPTIONS: Array<{ value: AnomalyCategory; label: string }> = [
  { value: 'frame_drop', label: '掉帧告警' },
  { value: 'velocity_spike', label: '速度突变' },
  { value: 'tracking_error', label: '跟踪误差' },
  { value: 'collision', label: '碰撞风险' },
  { value: 'grasp_failure', label: '抓取失败' },
  { value: 'sensor_glitch', label: '传感器异常' },
  { value: 'other', label: '其他问题' },
];

const EVENT_PRESETS = [
  { label: '接近目标 (reach)', color: '#38bdf8' },
  { label: '抓取方块 (grasp)', color: '#a78bfa' },
  { label: '放置归位 (place)', color: '#34d399' },
  { label: '失败片段 (failure)', color: '#f43f5e' },
];

export function QAReviewPanel() {
  const mode = useAuthStore((s) => s.mode);
  const user = useAuthStore((s) => s.user);
  const setShowLoginModal = useAuthStore((s) => s.setShowLoginModal);

  const activeMeta = useEpisodeStore((s) => s.activeMeta);
  const timelineEvents = useEpisodeStore((s) => s.timelineEvents);
  const auditLogs = useEpisodeStore((s) => s.auditLogs);
  const qaActionLoading = useEpisodeStore((s) => s.qaActionLoading);
  const error = useEpisodeStore((s) => s.error);
  const transitionActiveStatus = useEpisodeStore((s) => s.transitionActiveStatus);
  const createHumanAnnotation = useEpisodeStore((s) => s.createHumanAnnotation);
  const toggleAnnotationResolved = useEpisodeStore((s) => s.toggleAnnotationResolved);
  const createTimelineEvent = useEpisodeStore((s) => s.createTimelineEvent);
  const deleteTimelineEvent = useEpisodeStore((s) => s.deleteTimelineEvent);

  const [reason, setReason] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [annCategory, setAnnCategory] = useState<AnomalyCategory>('grasp_failure');
  const [annSeverity, setAnnSeverity] = useState<AnomalySeverity>('warning');
  const [annJoint, setAnnJoint] = useState<string>('');
  const [annComment, setAnnComment] = useState('');

  const canReview = mode === 'api' && (user?.role === 'admin' || user?.role === 'reviewer');
  const isAdmin = mode === 'api' && user?.role === 'admin';

  const toggleTag = (tagId: string) => {
    setSelectedTags((prev) =>
      prev.includes(tagId) ? prev.filter((t) => t !== tagId) : [...prev, tagId],
    );
  };

  const handleTransition = async (target: QAStatus) => {
    await transitionActiveStatus(target, reason, target === 'rejected' ? selectedTags : []);
    setReason('');
    setSelectedTags([]);
  };

  const handleCreateAnnotation = async () => {
    if (!activeMeta) return;
    const nowSec = Number(masterClock.getCurrentTime().toFixed(3));
    const buf = masterClock.getBuffer();
    const leftIdx = buf ? buf.findLeftIndex(nowSec) : 0;
    const frameIndex = buf ? buf.payload.frameIndices[leftIdx] : 0;

    await createHumanAnnotation({
      startTimeSec: nowSec,
      endTimeSec: Math.min(Number((nowSec + 0.3).toFixed(3)), activeMeta.durationSec),
      frameIndex,
      category: annCategory,
      severity: annSeverity,
      jointName: annJoint || null,
      comment: annComment.trim() || `人工打标 @ ${nowSec.toFixed(2)}s`,
    });
    setAnnComment('');
  };

  if (!activeMeta) {
    return (
      <div className="h-full w-full bg-surface-900 flex items-center justify-center text-xs text-zinc-500">
        请先从左侧选择一条 Episode
      </div>
    );
  }

  return (
    <div className="h-full w-full flex flex-col bg-surface-900 text-zinc-200 overflow-y-auto divide-y divide-surface-700">
      {/* Offline mode hint */}
      {mode !== 'api' && (
        <div className="px-3 py-2 bg-amber-500/10 text-amber-200 text-[11px] flex items-center justify-between gap-2">
          <span>当前为离线演示模式，质检状态流转与打标需连接后端 API。</span>
          <button
            type="button"
            onClick={() => setShowLoginModal(true)}
            className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-100 shrink-0"
          >
            登录连接
          </button>
        </div>
      )}

      {error && (
        <div className="px-3 py-2 bg-rose-500/15 text-rose-200 text-[11px] border-b border-rose-500/30">
          {error}
        </div>
      )}

      {/* 1. QA State Machine Section */}
      <div className="p-2.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-zinc-300 flex items-center gap-1.5">
            <ClipboardCheck className="w-3.5 h-3.5 text-violet-400" />
            质检工单状态流转
          </span>
          <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-surface-800 border border-surface-600 text-zinc-100">
            {STATUS_ZH[activeMeta.qaStatus]}
          </span>
        </div>

        {!canReview && mode === 'api' && (
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-400 bg-surface-850 border border-surface-700 rounded px-2 py-1.5">
            <Lock className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
            <span>
              当前角色为「{ROLE_ZH[user?.role ?? 'algorithm']}」，仅质检员或管理员可执行状态流转与打标。
            </span>
          </div>
        )}

        {/* Structured rejection tags & reason input when in_review or approved(admin) */}
        {((activeMeta.qaStatus === 'in_review' && canReview) ||
          (activeMeta.qaStatus === 'approved' && isAdmin)) && (
          <div className="space-y-1.5">
            {activeMeta.qaStatus === 'in_review' && (
              <div className="flex flex-wrap gap-1">
                {REJECTION_TAGS.map((tag) => {
                  const picked = selectedTags.includes(tag.id);
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      onClick={() => toggleTag(tag.id)}
                      className={`px-1.5 py-0.5 rounded text-[10px] border transition-colors ${
                        picked
                          ? 'bg-rose-500/20 text-rose-200 border-rose-500/50'
                          : 'bg-surface-850 text-zinc-400 border-surface-700 hover:text-zinc-200'
                      }`}
                    >
                      {tag.label}
                    </button>
                  );
                })}
              </div>
            )}
            <textarea
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={
                activeMeta.qaStatus === 'approved'
                  ? '撤回重审必须填写原因...'
                  : '输入复核说明（驳回时必填说明或勾选上方原因标签）...'
              }
              className="w-full rounded bg-surface-950 border border-surface-700 px-2 py-1.5 text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-violet-500"
            />
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex flex-wrap gap-1.5">
          {activeMeta.qaStatus === 'pending' && (
            <button
              type="button"
              disabled={!canReview || qaActionLoading}
              onClick={() => void handleTransition('in_review')}
              className="flex-1 px-2.5 py-1.5 rounded bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-white text-xs font-medium transition-colors"
            >
              认领并开始复核
            </button>
          )}

          {activeMeta.qaStatus === 'in_review' && (
            <>
              <button
                type="button"
                disabled={!canReview || qaActionLoading}
                onClick={() => void handleTransition('approved')}
                className="flex-1 flex items-center justify-center gap-1 px-2.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-medium transition-colors"
              >
                <CheckCircle2 className="w-3.5 h-3.5" /> 质检通过
              </button>
              <button
                type="button"
                disabled={!canReview || qaActionLoading}
                onClick={() => void handleTransition('rejected')}
                className="flex-1 flex items-center justify-center gap-1 px-2.5 py-1.5 rounded bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white text-xs font-medium transition-colors"
              >
                <XCircle className="w-3.5 h-3.5" /> 质检驳回
              </button>
            </>
          )}

          {activeMeta.qaStatus === 'rejected' && (
            <button
              type="button"
              disabled={!canReview || qaActionLoading}
              onClick={() => void handleTransition('in_review')}
              className="flex-1 flex items-center justify-center gap-1 px-2.5 py-1.5 rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white text-xs font-medium transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" /> 重新发起复核
            </button>
          )}

          {activeMeta.qaStatus === 'approved' && (
            <button
              type="button"
              disabled={!isAdmin || qaActionLoading}
              title={isAdmin ? '管理员撤回重审' : '仅管理员可撤回已通过工单'}
              onClick={() => void handleTransition('in_review')}
              className="flex-1 flex items-center justify-center gap-1 px-2.5 py-1.5 rounded bg-surface-800 hover:bg-surface-700 disabled:opacity-40 text-amber-300 border border-surface-600 text-xs transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" /> 管理员撤回重审
            </button>
          )}
        </div>
      </div>

      {/* 2. One-click Current Frame Human Annotation */}
      <div className="p-2.5 space-y-2">
        <div className="text-[11px] font-medium text-zinc-300 flex items-center justify-between">
          <span>当前帧人工打标</span>
          <span className="text-[10px] text-zinc-500">自动读取主时钟当前时间戳</span>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <select
            value={annCategory}
            onChange={(e) => setAnnCategory(e.target.value as AnomalyCategory)}
            className="rounded bg-surface-950 border border-surface-700 px-2 py-1 text-[11px] text-zinc-200 focus:outline-none focus:border-violet-500"
          >
            {CATEGORY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            value={annSeverity}
            onChange={(e) => setAnnSeverity(e.target.value as AnomalySeverity)}
            className="rounded bg-surface-950 border border-surface-700 px-2 py-1 text-[11px] text-zinc-200 focus:outline-none focus:border-violet-500"
          >
            <option value="info">提示 (Info)</option>
            <option value="warning">告警 (Warning)</option>
            <option value="critical">严重 (Critical)</option>
          </select>
        </div>

        <select
          value={annJoint}
          onChange={(e) => setAnnJoint(e.target.value)}
          className="w-full rounded bg-surface-950 border border-surface-700 px-2 py-1 text-[11px] text-zinc-200 focus:outline-none focus:border-violet-500"
        >
          <option value="">关联关节（全局 / 不指定）</option>
          {activeMeta.jointNames.map((j) => (
            <option key={j} value={j}>
              {j}
            </option>
          ))}
        </select>

        <div className="flex gap-1.5">
          <input
            type="text"
            value={annComment}
            onChange={(e) => setAnnComment(e.target.value)}
            placeholder="输入标注备注，如：末端抓取偏移..."
            className="flex-1 rounded bg-surface-950 border border-surface-700 px-2 py-1 text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-violet-500"
          />
          <button
            type="button"
            disabled={!canReview || qaActionLoading}
            onClick={() => void handleCreateAnnotation()}
            className="flex items-center gap-1 px-2.5 py-1 rounded bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-white text-[11px] font-medium shrink-0"
          >
            <Plus className="w-3.5 h-3.5" /> 打标
          </button>
        </div>

        {/* Resolve quick toggles for existing annotations */}
        {activeMeta.anomalies.length > 0 && mode === 'api' && (
          <div className="pt-1 space-y-1 max-h-36 overflow-y-auto">
            {activeMeta.anomalies.map((ann) => (
              <div
                key={ann.id}
                className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-surface-850 border border-surface-700/70 text-[10.5px]"
              >
                <button
                  type="button"
                  onClick={() => {
                    masterClock.pause();
                    masterClock.seek(ann.startTimeSec);
                    masterClock.setHighlight({
                      jointName: ann.jointName,
                      reason: ann.comment,
                      timestampSec: ann.startTimeSec,
                      zoomWindowSec: 3.0,
                    });
                  }}
                  className="text-left truncate text-zinc-300 hover:text-violet-300"
                >
                  <span className="font-mono text-violet-300 mr-1">
                    {ann.startTimeSec.toFixed(2)}s
                  </span>
                  <span className={ann.isResolved ? 'line-through text-zinc-500' : ''}>
                    {ann.comment}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={!canReview}
                  onClick={() => void toggleAnnotationResolved(ann.id, !ann.isResolved)}
                  className={`px-1.5 py-0.5 rounded border text-[10px] shrink-0 disabled:opacity-40 ${
                    ann.isResolved
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : 'bg-surface-900 text-zinc-400 border-surface-700 hover:text-zinc-200'
                  }`}
                >
                  {ann.isResolved ? '已处理' : '待处理'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 2.5. Timeline Events / Subtask Slicing (Foxglove Events) */}
      <div className="p-2.5 space-y-2">
        <div className="text-[11px] font-medium text-zinc-300 flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <Flag className="w-3.5 h-3.5 text-sky-400" />
            子任务事件切片（Events · {timelineEvents.length}）
          </span>
          <span className="text-[10px] text-zinc-500">以当前帧起切 2.5s</span>
        </div>

        <div className="flex flex-wrap gap-1">
          {EVENT_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              disabled={mode !== 'api'}
              onClick={() => {
                const start = Number(masterClock.getCurrentTime().toFixed(2));
                const end = Math.min(Number((start + 2.5).toFixed(2)), activeMeta.durationSec);
                void createTimelineEvent({
                  label: preset.label,
                  startTimeSec: start,
                  endTimeSec: end,
                  color: preset.color,
                  note: `人工切片 ${start.toFixed(2)}s – ${end.toFixed(2)}s`,
                });
              }}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-[10px] text-zinc-300 disabled:opacity-40"
            >
              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: preset.color }} />
              <span>+ {preset.label}</span>
            </button>
          ))}
        </div>

        {timelineEvents.length > 0 && (
          <div className="space-y-1 max-h-28 overflow-y-auto">
            {timelineEvents.map((ev) => (
              <div
                key={ev.id}
                className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-surface-850 border border-surface-700/70 text-[10.5px]"
              >
                <button
                  type="button"
                  onClick={() => {
                    masterClock.pause();
                    masterClock.seek(ev.start_time_sec);
                  }}
                  className="flex items-center gap-1.5 truncate text-left text-zinc-200 hover:text-sky-300"
                >
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: ev.color }} />
                  <span className="font-mono text-sky-300 shrink-0">
                    {ev.start_time_sec.toFixed(1)}–{ev.end_time_sec.toFixed(1)}s
                  </span>
                  <span className="truncate">{ev.label}</span>
                </button>
                {canReview && (
                  <button
                    type="button"
                    onClick={() => void deleteTimelineEvent(ev.id)}
                    className="text-zinc-500 hover:text-rose-400 p-0.5 shrink-0"
                    title="删除事件切片"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Immutable Audit Log Timeline */}
      <div className="p-2.5 space-y-2">
        <div className="text-[11px] font-medium text-zinc-300 flex items-center gap-1.5">
          <History className="w-3.5 h-3.5 text-violet-400" />
          状态流转与操作审计日志（{auditLogs.length}）
        </div>

        {auditLogs.length === 0 ? (
          <div className="text-[11px] text-zinc-500 py-2">暂无审计记录</div>
        ) : (
          <div className="space-y-1.5">
            {auditLogs.map((log) => (
              <div
                key={log.id}
                className="px-2 py-1.5 rounded bg-surface-850 border border-surface-700/70 text-[10.5px]"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-zinc-200 font-medium">
                    {log.actor_username ?? '系统'}
                    <span className="ml-1 text-[9.5px] px-1 py-0.5 rounded bg-surface-800 text-zinc-400 border border-surface-700">
                      {ROLE_ZH[log.actor_role] ?? log.actor_role}
                    </span>
                  </span>
                  <span className="font-mono text-[9.5px] text-zinc-500">
                    {new Date(log.created_at).toLocaleTimeString('zh-CN', { hour12: false })}
                  </span>
                </div>
                <div className="mt-1 font-mono text-[10px] text-violet-300">
                  {log.from_status ? STATUS_ZH[log.from_status] : '入库'} →{' '}
                  {log.to_status ? STATUS_ZH[log.to_status] : log.action}
                </div>
                {log.reason && <div className="mt-0.5 text-zinc-400">{log.reason}</div>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
