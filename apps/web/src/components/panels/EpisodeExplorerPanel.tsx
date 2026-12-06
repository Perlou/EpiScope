import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  Download,
  Search,
  ShieldAlert,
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

  const catalog = useEpisodeStore((s) => s.catalog);
  const filters = useEpisodeStore((s) => s.filters);
  const activeEpisodeId = useEpisodeStore((s) => s.activeEpisodeId);
  const activeMeta = useEpisodeStore((s) => s.activeMeta);
  const loading = useEpisodeStore((s) => s.loading);
  const setFilters = useEpisodeStore((s) => s.setFilters);
  const loadEpisodeById = useEpisodeStore((s) => s.loadEpisodeById);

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
            轨迹列表（{catalog.length}）
          </span>
          {mode === 'api' && (
            <button
              type="button"
              onClick={() => void handleExportManifest()}
              title="导出已通过审核的训练子集 Manifest JSON"
              className="inline-flex items-center gap-1 text-[10px] text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 px-1.5 py-0.5 rounded transition-colors"
            >
              <Download className="w-3 h-3" /> 导出训练清单
            </button>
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

        <div className="p-1.5 space-y-1 max-h-48 overflow-y-auto">
          {catalog.map((ep) => {
            const active = ep.id === activeEpisodeId;
            const st = STATUS_META[ep.qaStatus] ?? STATUS_META.pending;
            return (
              <button
                key={ep.id}
                type="button"
                disabled={loading}
                onClick={() => void loadEpisodeById(ep.id)}
                className={`w-full text-left px-2 py-1.5 rounded border transition-colors ${
                  active
                    ? 'bg-violet-500/12 border-violet-500/50 text-zinc-100'
                    : 'bg-surface-900 border-transparent hover:bg-surface-800/80 hover:border-surface-700 text-zinc-300'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="font-mono text-[11.5px] font-semibold tracking-tight">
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
