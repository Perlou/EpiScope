import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  Clock,
  Cpu,
  Database,
  Download,
  Search,
  ShieldAlert,
  Sparkles,
  Square,
  XCircle,
} from 'lucide-react';
import { masterClock } from '@/core/MasterClock';
import { apiClient, type QAStatus } from '@/services/apiClient';
import { useAuthStore } from '@/store/useAuthStore';
import { useEpisodeStore } from '@/store/useEpisodeStore';
import type { PrecheckAnomaly } from '@/workers/types';

const STATUS_META: Record<string, { label: string; dot: string; cls: string }> = {
  pending: {
    label: '待复核',
    dot: 'bg-amber-400',
    cls: 'text-amber-300 bg-amber-500/10 border-amber-500/25',
  },
  in_review: {
    label: '复核中',
    dot: 'bg-sky-400',
    cls: 'text-sky-300 bg-sky-500/10 border-sky-500/25',
  },
  approved: {
    label: '已通过',
    dot: 'bg-emerald-400',
    cls: 'text-emerald-300 bg-emerald-500/10 border-emerald-500/25',
  },
  rejected: {
    label: '已驳回',
    dot: 'bg-rose-400',
    cls: 'text-rose-300 bg-rose-500/10 border-rose-500/25',
  },
};

const CATEGORY_META: Record<string, { label: string; cls: string }> = {
  frame_drop: {
    label: '掉帧',
    cls: 'bg-rose-500/15 text-rose-300 border-rose-500/35',
  },
  velocity_spike: {
    label: '速度突变',
    cls: 'bg-orange-500/15 text-orange-300 border-orange-500/35',
  },
  tracking_error: {
    label: '跟踪误差',
    cls: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
  },
  nan_value: {
    label: '数值异常',
    cls: 'bg-red-500/20 text-red-300 border-red-500/40',
  },
  grasp_failure: {
    label: '抓取失败',
    cls: 'bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/35',
  },
  collision: {
    label: '碰撞风险',
    cls: 'bg-rose-500/20 text-rose-200 border-rose-500/40',
  },
};

export function EpisodeExplorerPanel() {
  const mode = useAuthStore((s) => s.mode);
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);

  const catalog = useEpisodeStore((s) => s.catalog);
  const filters = useEpisodeStore((s) => s.filters);
  const activeEpisodeId = useEpisodeStore((s) => s.activeEpisodeId);
  const activeMeta = useEpisodeStore((s) => s.activeMeta);
  const loading = useEpisodeStore((s) => s.loading);
  const setFilters = useEpisodeStore((s) => s.setFilters);
  const loadEpisodeById = useEpisodeStore((s) => s.loadEpisodeById);
  const refreshCatalog = useEpisodeStore((s) => s.refreshCatalog);

  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchFeedback, setBatchFeedback] = useState<string | null>(null);
  const [selectedDataset, setSelectedDataset] = useState<string>('');

  const datasetNames = Array.from(new Set(catalog.map((c) => c.datasetName))).sort();
  const visibleCatalog = selectedDataset
    ? catalog.filter((c) => c.datasetName === selectedDataset)
    : catalog;

  const canBatchQA =
    mode === 'api' && Boolean(token) && (user?.role === 'admin' || user?.role === 'reviewer');

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAll = () => {
    if (selectedIds.length === catalog.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(catalog.map((c) => c.id));
    }
  };

  const handleBatchTransition = async (targetStatus: 'approved' | 'rejected') => {
    if (!token || selectedIds.length === 0) return;
    setBatchBusy(true);
    setBatchFeedback(null);
    try {
      const res = await apiClient.batchTransitionQa(token, {
        episode_ids: selectedIds,
        target_status: targetStatus,
        reason:
          targetStatus === 'approved' ? '批量质检复核通过' : '批量质检复核驳回（待重新采集）',
        rejection_tags: targetStatus === 'rejected' ? ['batch_rejected'] : [],
        auto_claim_pending: true,
      });
      setBatchFeedback(
        `批量${targetStatus === 'approved' ? '通过' : '驳回'}完成：成功 ${res.succeeded}/${res.requested}` +
          (res.failed > 0 ? `，失败 ${res.failed}` : ''),
      );
      setSelectedIds([]);
      await refreshCatalog();
    } catch (err) {
      setBatchFeedback(err instanceof Error ? err.message : '批量操作失败');
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchVlmQa = async () => {
    if (!token || selectedIds.length === 0) return;
    setBatchBusy(true);
    setBatchFeedback(null);
    let ok = 0;
    for (const epId of selectedIds) {
      try {
        await apiClient.runVlmQa(token, epId);
        ok += 1;
      } catch {
        // continue batch
      }
    }
    setBatchFeedback(`已为 ${ok}/${selectedIds.length} 条轨迹完成 VLM 视觉语义质检`);
    setBatchBusy(false);
    setSelectedIds([]);
  };

  const handleJumpAnomaly = (ann: PrecheckAnomaly) => {
    masterClock.pause();
    masterClock.seek(ann.startTimeSec);
    masterClock.setHighlight({
      jointName: ann.jointName,
      reason: ann.comment,
      timestampSec: ann.startTimeSec,
      zoomWindowSec: 3.0,
    });
  };

  const handleExportManifest = async () => {
    if (mode !== 'api' || !token) return;
    const manifest = await apiClient.exportManifest(token, 'approved');
    const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `episcope_approved_manifest_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="h-full w-full flex flex-col bg-surface-900 text-zinc-200 overflow-hidden">
      {/* Section 1: Multi-dim Filter & Episode List */}
      <div className="border-b border-surface-700">
        <div className="px-2.5 py-1.5 bg-surface-850 border-b border-surface-700/70 flex items-center justify-between">
          <span className="text-[11px] font-medium text-zinc-300 flex items-center gap-1.5">
            <Database className="w-3.5 h-3.5 text-violet-400" />
            轨迹列表（{visibleCatalog.length}/{catalog.length}）
          </span>
          {mode === 'api' && (
            <div className="flex items-center gap-1">
              {canBatchQA && (
                <button
                  type="button"
                  onClick={() => {
                    setBatchMode((v) => !v);
                    setSelectedIds([]);
                    setBatchFeedback(null);
                  }}
                  className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border transition-colors ${
                    batchMode
                      ? 'text-violet-200 bg-violet-500/20 border-violet-500/45'
                      : 'text-zinc-300 bg-surface-900 hover:bg-surface-800 border-surface-700'
                  }`}
                  title="开启批量勾选：一键批量审批、驳回或派发 VLM 质检"
                >
                  <CheckSquare className="w-3 h-3" /> {batchMode ? '退出批量' : '批量质检'}
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleExportManifest()}
                title="导出已通过审核的训练子集 Manifest JSON"
                className="inline-flex items-center gap-1 text-[10px] text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 px-1.5 py-0.5 rounded transition-colors"
              >
                <Download className="w-3 h-3" /> 导出清单
              </button>
            </div>
          )}
        </div>

        {/* Multi-dimensional filter toolbar */}
        <div className="px-2 py-1.5 bg-surface-950/40 border-b border-surface-700/60 space-y-1.5">
          <div className="relative">
            <Search className="w-3 h-3 text-zinc-500 absolute left-2 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={filters.q ?? ''}
              onChange={(e) => void setFilters({ q: e.target.value })}
              placeholder="检索编号 / 任务关键词..."
              className="w-full rounded bg-surface-900 border border-surface-700 pl-6 pr-2 py-1 text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-violet-500"
            />
          </div>
          {datasetNames.length > 1 && (
            <select
              value={selectedDataset}
              onChange={(e) => setSelectedDataset(e.target.value)}
              className="w-full rounded bg-surface-900 border border-surface-700 px-1.5 py-1 text-[11px] text-zinc-200 focus:outline-none focus:border-violet-500"
            >
              <option value="">全部数据集（{datasetNames.length} 个）</option>
              {datasetNames.map((name) => (
                <option key={name} value={name}>
                  {name}（{catalog.filter((c) => c.datasetName === name).length}）
                </option>
              ))}
            </select>
          )}
          <div className="flex items-center gap-1.5">
            <select
              value={filters.qa_status ?? ''}
              onChange={(e) => void setFilters({ qa_status: e.target.value as QAStatus | '' })}
              className="flex-1 rounded bg-surface-900 border border-surface-700 px-1.5 py-0.5 text-[10.5px] text-zinc-300 focus:outline-none focus:border-violet-500"
            >
              <option value="">全部状态</option>
              <option value="pending">待复核</option>
              <option value="in_review">复核中</option>
              <option value="approved">已通过</option>
              <option value="rejected">已驳回</option>
            </select>
            <button
              type="button"
              onClick={() => void setFilters({ has_anomalies: !filters.has_anomalies })}
              className={`px-2 py-0.5 rounded text-[10.5px] border transition-colors shrink-0 ${
                filters.has_anomalies
                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                  : 'bg-surface-900 text-zinc-400 border-surface-700 hover:text-zinc-200'
              }`}
            >
              仅看异常
            </button>
          </div>
        </div>

        {batchMode && canBatchQA && (
          <div className="px-2 py-1.5 bg-violet-500/10 border-b border-violet-500/30 space-y-1.5 text-[10.5px]">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={toggleSelectAll}
                className="inline-flex items-center gap-1 text-violet-200 hover:text-white"
              >
                {selectedIds.length === catalog.length && catalog.length > 0 ? (
                  <CheckSquare className="w-3 h-3" />
                ) : (
                  <Square className="w-3 h-3" />
                )}
                全选（已选 {selectedIds.length}）
              </button>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={batchBusy || selectedIds.length === 0}
                  onClick={() => void handleBatchTransition('approved')}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white"
                >
                  <CheckCircle2 className="w-2.5 h-2.5" /> 通过
                </button>
                <button
                  type="button"
                  disabled={batchBusy || selectedIds.length === 0}
                  onClick={() => void handleBatchTransition('rejected')}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white"
                >
                  <XCircle className="w-2.5 h-2.5" /> 驳回
                </button>
                <button
                  type="button"
                  disabled={batchBusy || selectedIds.length === 0}
                  onClick={() => void handleBatchVlmQa()}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-fuchsia-600 hover:bg-fuchsia-500 disabled:opacity-40 text-white"
                  title="为选中轨迹批量运行 VLM 2x2 拼图视觉质检"
                >
                  <Sparkles className="w-2.5 h-2.5" /> VLM
                </button>
              </div>
            </div>
            {batchFeedback && (
              <div className="text-[10px] text-emerald-300 font-mono">{batchFeedback}</div>
            )}
          </div>
        )}

        <div className="p-1.5 space-y-1 max-h-60 overflow-y-auto">
          {visibleCatalog.map((ep) => {
            const active = ep.id === activeEpisodeId;
            const checked = selectedIds.includes(ep.id);
            const st = STATUS_META[ep.qaStatus] ?? STATUS_META.pending;
            return (
              <button
                key={ep.id}
                type="button"
                disabled={loading}
                onClick={() => {
                  if (batchMode) {
                    toggleSelect(ep.id);
                  } else {
                    void loadEpisodeById(ep.id);
                  }
                }}
                className={`w-full text-left px-2 py-1.5 rounded border transition-colors ${
                  checked && batchMode
                    ? 'bg-violet-500/18 border-violet-500/60 text-zinc-100'
                    : active
                      ? 'bg-violet-500/12 border-violet-500/50 text-zinc-100'
                      : 'bg-surface-900 border-transparent hover:bg-surface-800/80 hover:border-surface-700 text-zinc-300'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="font-mono text-[11.5px] font-semibold tracking-tight inline-flex items-center gap-1.5">
                    {batchMode &&
                      (checked ? (
                        <CheckSquare className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                      ) : (
                        <Square className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                      ))}
                    {ep.episodeCode}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border ${st.cls}`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} />
                    {st.label}
                  </span>
                </div>
                <div className="text-[11px] text-zinc-400 truncate mt-0.5">{ep.taskName}</div>
                <div className="flex items-center gap-2.5 mt-1 text-[10px] font-mono text-zinc-500 tabular-nums">
                  <span className="flex items-center gap-1">
                    <Cpu className="w-3 h-3" /> {ep.robotType}
                  </span>
                  <span className="flex items-center gap-1">
                    <Clock className="w-3 h-3" /> {ep.durationSec.toFixed(1)}s · {ep.fps}Hz
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Section 2: Auto Precheck Metrics */}
      {activeMeta && (
        <div className="border-b border-surface-700">
          <div className="px-2.5 py-1.5 bg-surface-850 border-b border-surface-700/70 flex items-center justify-between">
            <span className="text-[11px] font-medium text-zinc-300 flex items-center gap-1.5">
              <ShieldAlert className="w-3.5 h-3.5 text-violet-400" />
              自动预检摘要
            </span>
            <span className="text-[10px] font-mono text-zinc-500 tabular-nums">
              掉帧阈值 &gt; {activeMeta.precheckSummary.effectiveDropThresholdMs}ms
            </span>
          </div>

          <div className="grid grid-cols-2 divide-x divide-y divide-surface-700/80 bg-surface-950/40 text-[11px]">
            <div className="px-2.5 py-1.5">
              <div className="text-zinc-500 text-[10px]">掉帧次数</div>
              <div
                className={`font-mono font-semibold text-sm tabular-nums ${
                  activeMeta.precheckSummary.dropFrameCount > 0 ? 'text-rose-400' : 'text-emerald-400'
                }`}
              >
                {activeMeta.precheckSummary.dropFrameCount}
              </div>
            </div>
            <div className="px-2.5 py-1.5">
              <div className="text-zinc-500 text-[10px]">速度突变</div>
              <div
                className={`font-mono font-semibold text-sm tabular-nums ${
                  activeMeta.precheckSummary.velocitySpikeCount > 0
                    ? 'text-orange-400'
                    : 'text-emerald-400'
                }`}
              >
                {activeMeta.precheckSummary.velocitySpikeCount}
              </div>
            </div>
            <div className="px-2.5 py-1.5">
              <div className="text-zinc-500 text-[10px]">跟踪误差 RMSE</div>
              <div className="font-mono font-semibold text-sm text-sky-300 tabular-nums">
                {activeMeta.precheckSummary.trackingRmse.toFixed(4)} rad
              </div>
            </div>
            <div className="px-2.5 py-1.5">
              <div className="text-zinc-500 text-[10px]">峰值角速度</div>
              <div className="font-mono font-semibold text-sm text-zinc-200 tabular-nums">
                {activeMeta.precheckSummary.maxVelocitySpike.toFixed(2)} rad/s
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Section 3: Clickable Anomaly & Human Annotation Events */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        <div className="px-2.5 py-1.5 bg-surface-850 border-b border-surface-700/70 flex items-center justify-between">
          <span className="text-[11px] font-medium text-zinc-300">
            异常与标注事件（{activeMeta?.anomalies.length ?? 0}）
          </span>
          <span className="text-[10px] text-zinc-500">点击跳转并高亮关节</span>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-surface-700/60">
          {!activeMeta || activeMeta.anomalies.length === 0 ? (
            <div className="h-28 flex flex-col items-center justify-center text-emerald-400/80 text-xs gap-1.5 px-3">
              <CheckCircle2 className="w-5 h-5" />
              <span>预检通过，未检测到异常帧</span>
            </div>
          ) : (
            activeMeta.anomalies.map((ann) => {
              const cat = CATEGORY_META[ann.category] ?? {
                label: ann.category,
                cls: 'bg-zinc-700/40 text-zinc-300 border-zinc-600/40',
              };
              return (
                <button
                  key={ann.id}
                  type="button"
                  onClick={() => handleJumpAnomaly(ann)}
                  className="w-full text-left px-2.5 py-2 hover:bg-surface-800/80 transition-colors group"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="flex items-center gap-1.5 text-[11px] font-mono font-medium text-zinc-100 tabular-nums">
                      <AlertTriangle
                        className={`w-3.5 h-3.5 shrink-0 ${
                          ann.severity === 'critical' ? 'text-rose-400' : 'text-amber-400'
                        }`}
                      />
                      <span>{ann.startTimeSec.toFixed(2)}s</span>
                      <span className="text-zinc-500">· 第 {ann.frameIndex} 帧</span>
                    </span>
                    <div className="flex items-center gap-1">
                      {ann.source === 'human' && (
                        <span className="text-[9.5px] px-1 py-0.5 rounded bg-violet-500/15 text-violet-300 border border-violet-500/30">
                          人工
                        </span>
                      )}
                      <span className={`text-[10px] px-1.5 py-0.5 rounded border ${cat.cls}`}>
                        {cat.label}
                      </span>
                    </div>
                  </div>
                  <div
                    className={`text-[11px] mt-1 leading-snug ${
                      ann.isResolved
                        ? 'line-through text-zinc-500'
                        : 'text-zinc-400 group-hover:text-zinc-300'
                    }`}
                  >
                    {ann.comment}
                  </div>
                  {ann.jointName && (
                    <div className="text-[10px] font-mono text-violet-300 mt-1">
                      定位关节：{ann.jointName}
                    </div>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
