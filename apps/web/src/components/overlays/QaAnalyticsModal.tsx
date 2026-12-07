import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Cpu,
  Database,
  RefreshCw,
  X,
} from 'lucide-react';
import { apiClient, type ApiQAAnalytics } from '@/services/apiClient';
import { useAuthStore } from '@/store/useAuthStore';
import { useEpisodeStore } from '@/store/useEpisodeStore';

interface QaAnalyticsModalProps {
  open: boolean;
  onClose: () => void;
}

const CAT_LABELS: Record<string, string> = {
  frame_drop: '掉帧异常',
  velocity_spike: '速度突变',
  tracking_error: '跟踪误差',
  nan_value: '数值 NaN',
  grasp_failure: '抓空 / 滑脱',
  collision: '碰撞风险',
  sensor_glitch: '传感器 / 遮挡',
  other: '其他标注',
};

const STATUS_LABEL: Record<string, string> = {
  pending: '待复核',
  in_review: '复核中',
  approved: '已通过',
  rejected: '已驳回',
};

export function QaAnalyticsModal({ open, onClose }: QaAnalyticsModalProps) {
  const token = useAuthStore((s) => s.token);
  const mode = useAuthStore((s) => s.mode);
  const loadEpisodeById = useEpisodeStore((s) => s.loadEpisodeById);

  const [data, setData] = useState<ApiQAAnalytics | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchStats = async () => {
    if (mode !== 'api' || !token) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.fetchQaAnalytics(token);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载质检统计失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void fetchStats();
    }
  }, [open, token, mode]);

  if (!open) return null;

  const maxCatCount = Math.max(
    ...(data?.anomaly_by_category.map((c) => c.count) ?? [1]),
    1,
  );
  const totalEp = Math.max(data?.total_episodes ?? 0, 1);

  return (
    <div className="fixed inset-0 z-[220] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-4xl max-h-[88vh] rounded-xl bg-surface-900 border border-surface-700 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 bg-surface-850 border-b border-surface-700 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-violet-400" />
            <span className="text-sm font-semibold text-zinc-100">
              数据质检运营统计看板（QA Analytics）
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void fetchStats()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-surface-800 hover:bg-surface-700 border border-surface-600 text-xs text-zinc-200 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭质检看板"
              className="p-1 rounded hover:bg-surface-800 text-zinc-400 hover:text-zinc-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs text-zinc-200">
          {mode !== 'api' || !token ? (
            <div className="p-6 text-center rounded-lg border border-surface-700 bg-surface-950/50 text-zinc-400">
              当前处于离线模式，请登录后连接 EpiScope 后端查看租户级实时质检统计看板。
            </div>
          ) : error ? (
            <div className="p-3 rounded border border-rose-500/40 bg-rose-500/10 text-rose-300">
              {error}
            </div>
          ) : !data ? (
            <div className="p-8 text-center text-zinc-400">正在聚合组织级质检指标...</div>
          ) : (
            <>
              {/* 1. Top KPI Grid */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div className="p-3 rounded-lg bg-surface-950/60 border border-surface-700">
                  <div className="text-zinc-400 flex items-center gap-1">
                    <Database className="w-3.5 h-3.5 text-violet-400" /> 组织轨迹总量
                  </div>
                  <div className="text-2xl font-mono font-bold text-zinc-100 mt-1 tabular-nums">
                    {data.total_episodes}
                  </div>
                  <div className="text-[11px] font-mono text-zinc-400 mt-0.5">
                    {data.total_frames.toLocaleString()} 帧 · {data.total_duration_sec.toFixed(1)}s
                  </div>
                </div>

                <div className="p-3 rounded-lg bg-surface-950/60 border border-surface-700">
                  <div className="text-zinc-400 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> 质检良品率
                  </div>
                  <div className="text-2xl font-mono font-bold text-emerald-400 mt-1 tabular-nums">
                    {data.approval_rate_pct.toFixed(1)}%
                  </div>
                  <div className="text-[11px] font-mono text-zinc-400 mt-0.5">
                    通过 {data.status_counts.approved ?? 0} / 驳回 {data.status_counts.rejected ?? 0}
                  </div>
                </div>

                <div className="p-3 rounded-lg bg-surface-950/60 border border-surface-700">
                  <div className="text-zinc-400 flex items-center gap-1">
                    <Activity className="w-3.5 h-3.5 text-sky-400" /> 平均跟踪 RMSE
                  </div>
                  <div className="text-2xl font-mono font-bold text-sky-300 mt-1 tabular-nums">
                    {data.avg_tracking_rmse.toFixed(4)}
                  </div>
                  <div className="text-[11px] text-zinc-400 mt-0.5">Action vs State (rad)</div>
                </div>

                <div className="p-3 rounded-lg bg-surface-950/60 border border-surface-700">
                  <div className="text-zinc-400 flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400" /> 预检物理告警
                  </div>
                  <div className="text-2xl font-mono font-bold text-amber-300 mt-1 tabular-nums">
                    {data.total_drop_frames + data.total_velocity_spikes}
                  </div>
                  <div className="text-[11px] font-mono text-zinc-400 mt-0.5">
                    掉帧 {data.total_drop_frames} · 突变 {data.total_velocity_spikes}
                  </div>
                </div>
              </div>

              {/* 2. QA Status Funnel Bar */}
              <div className="p-3 rounded-lg bg-surface-950/50 border border-surface-700 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-zinc-200">质检工单状态分布</span>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono">
                    <span className="text-emerald-400">
                      已通过: {data.status_counts.approved ?? 0}
                    </span>
                    <span className="text-sky-400">
                      复核中: {data.status_counts.in_review ?? 0}
                    </span>
                    <span className="text-amber-400">
                      待复核: {data.status_counts.pending ?? 0}
                    </span>
                    <span className="text-rose-400">
                      已驳回: {data.status_counts.rejected ?? 0}
                    </span>
                  </div>
                </div>
                <div className="h-3 w-full rounded-full bg-surface-800 overflow-hidden flex">
                  <div
                    style={{ width: `${((data.status_counts.approved ?? 0) / totalEp) * 100}%` }}
                    className="bg-emerald-500"
                    title="已通过"
                  />
                  <div
                    style={{ width: `${((data.status_counts.in_review ?? 0) / totalEp) * 100}%` }}
                    className="bg-sky-500"
                    title="复核中"
                  />
                  <div
                    style={{ width: `${((data.status_counts.pending ?? 0) / totalEp) * 100}%` }}
                    className="bg-amber-500"
                    title="待复核"
                  />
                  <div
                    style={{ width: `${((data.status_counts.rejected ?? 0) / totalEp) * 100}%` }}
                    className="bg-rose-500"
                    title="已驳回"
                  />
                </div>
              </div>

              {/* 3. Anomaly Breakdown + Robot Breakdown */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-3 rounded-lg bg-surface-950/50 border border-surface-700 space-y-2">
                  <div className="font-medium text-zinc-200">高频异常标注分布</div>
                  {data.anomaly_by_category.length === 0 ? (
                    <div className="text-zinc-400 py-4 text-center">暂无异常标注记录</div>
                  ) : (
                    <div className="space-y-2">
                      {data.anomaly_by_category.map((cat) => (
                        <div key={cat.category} className="space-y-1">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-zinc-200">
                              {CAT_LABELS[cat.category] ?? cat.category}
                            </span>
                            <span className="font-mono text-zinc-400 tabular-nums">
                              {cat.count}（严重 {cat.error_count} / 警告 {cat.warning_count}）
                            </span>
                          </div>
                          <div className="h-2 rounded bg-surface-800 overflow-hidden">
                            <div
                              style={{ width: `${Math.max((cat.count / maxCatCount) * 100, 6)}%` }}
                              className="h-full bg-gradient-to-r from-violet-500 to-rose-500 rounded"
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="p-3 rounded-lg bg-surface-950/50 border border-surface-700 space-y-2">
                  <div className="font-medium text-zinc-200 flex items-center gap-1.5">
                    <Cpu className="w-3.5 h-3.5 text-violet-400" /> 按机器人机型统计
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left font-mono text-[11px]">
                      <thead className="text-zinc-400 border-b border-surface-700">
                        <tr>
                          <th className="py-1">机型</th>
                          <th className="py-1">总数</th>
                          <th className="py-1">良品率</th>
                          <th className="py-1">均 RMSE</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-surface-800">
                        {data.by_robot_type.map((row) => (
                          <tr key={row.key}>
                            <td className="py-1.5 text-zinc-100">{row.key}</td>
                            <td className="py-1.5 tabular-nums">{row.total}</td>
                            <td className="py-1.5 text-emerald-400 tabular-nums">
                              {row.approval_rate_pct.toFixed(1)}%
                            </td>
                            <td className="py-1.5 text-sky-300 tabular-nums">
                              {row.avg_rmse.toFixed(4)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              {/* 4. By Dataset Table */}
              <div className="p-3 rounded-lg bg-surface-950/50 border border-surface-700 space-y-2">
                <div className="font-medium text-zinc-200">按数据集质量排行</div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left font-mono text-[11px]">
                    <thead className="text-zinc-400 border-b border-surface-700">
                      <tr>
                        <th className="py-1">数据集</th>
                        <th className="py-1">总数</th>
                        <th className="py-1">已通过</th>
                        <th className="py-1">已驳回</th>
                        <th className="py-1">待/复核</th>
                        <th className="py-1">良品率</th>
                        <th className="py-1">均 RMSE</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-surface-800">
                      {data.by_dataset.map((row) => (
                        <tr key={row.key}>
                          <td className="py-1.5 text-zinc-100">{row.key}</td>
                          <td className="py-1.5">{row.total}</td>
                          <td className="py-1.5 text-emerald-400">{row.approved}</td>
                          <td className="py-1.5 text-rose-400">{row.rejected}</td>
                          <td className="py-1.5 text-amber-300">{row.pending + row.in_review}</td>
                          <td className="py-1.5 text-emerald-300">
                            {row.approval_rate_pct.toFixed(1)}%
                          </td>
                          <td className="py-1.5 text-sky-300">{row.avg_rmse.toFixed(4)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 5. Recent Audit Decisions */}
              {data.recent_decisions.length > 0 && (
                <div className="p-3 rounded-lg bg-surface-950/50 border border-surface-700 space-y-2">
                  <div className="font-medium text-zinc-200">近期质检审批动态（点击跳转轨迹）</div>
                  <div className="space-y-1">
                    {data.recent_decisions.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => {
                          void loadEpisodeById(d.episode_id);
                          onClose();
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded bg-surface-900 hover:bg-surface-800 border border-surface-800 flex items-center justify-between gap-2 transition-colors"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono font-semibold text-violet-300 shrink-0">
                            {d.episode_code}
                          </span>
                          <span className="text-zinc-400 shrink-0">{d.actor_username}</span>
                          <span className="font-mono text-[11px] text-zinc-200 shrink-0">
                            {STATUS_LABEL[d.from_status ?? ''] ?? d.from_status ?? '-'} →{' '}
                            {STATUS_LABEL[d.to_status ?? ''] ?? d.to_status ?? '-'}
                          </span>
                          {d.reason && (
                            <span className="text-zinc-400 truncate">· {d.reason}</span>
                          )}
                        </div>
                        <span className="font-mono text-[10px] text-zinc-500 shrink-0">
                          {new Date(d.created_at).toLocaleString()}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
