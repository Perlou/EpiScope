import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  RefreshCw,
  ThumbsDown,
  ThumbsUp,
  Wrench,
  X,
} from 'lucide-react';
import {
  apiClient,
  type ApiAgentMetricsSummary,
  type ApiAgentTrace,
} from '@/services/apiClient';
import { useAuthStore } from '@/store/useAuthStore';
import { useCopilotStore } from '@/store/useCopilotStore';

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  success: { label: '成功', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' },
  fallback: { label: '规则降级', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/35' },
  timeout: { label: '超时', cls: 'bg-orange-500/15 text-orange-300 border-orange-500/35' },
  error: { label: '错误', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/35' },
};

export function ObservabilityModal() {
  const show = useCopilotStore((s) => s.showObservabilityModal);
  const setShow = useCopilotStore((s) => s.setShowObservabilityModal);
  const token = useAuthStore((s) => s.token);
  const mode = useAuthStore((s) => s.mode);
  const user = useAuthStore((s) => s.user);

  const [metrics, setMetrics] = useState<ApiAgentMetricsSummary | null>(null);
  const [traces, setTraces] = useState<ApiAgentTrace[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadData = useCallback(async () => {
    if (mode !== 'api' || !token) return;
    setLoading(true);
    try {
      const [m, t] = await Promise.all([
        apiClient.fetchAgentMetrics(token),
        apiClient.fetchAgentTraces(token, { status: statusFilter || undefined, page_size: 30 }),
      ]);
      setMetrics(m);
      setTraces(t.items);
    } finally {
      setLoading(false);
    }
  }, [mode, token, statusFilter]);

  useEffect(() => {
    if (show) {
      void loadData();
    }
  }, [show, loadData]);

  if (!show) return null;

  const maxToolHits = Math.max(...(metrics?.tool_distribution.map((t) => t.count) ?? [1]), 1);

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-5xl max-h-[86vh] flex flex-col rounded-lg bg-surface-900 border border-surface-700 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-4 py-2.5 bg-surface-850 border-b border-surface-700 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-violet-400" />
            <span className="text-sm font-semibold text-zinc-100">
              EpiCopilot 可观测性监控台（Agent Observability）
            </span>
            <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-surface-800 border border-surface-700 text-zinc-400">
              视图范围：{user?.role === 'admin' ? '全员全局 Trace' : '当前用户 Trace'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-surface-800 hover:bg-surface-700 border border-surface-600 text-[11px] text-zinc-200"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} /> 刷新
            </button>
            <button
              type="button"
              onClick={() => setShow(false)}
              className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-surface-700"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {mode !== 'api' ? (
          <div className="p-8 text-center text-xs text-zinc-400">
            当前为离线演示模式，请连接在线 API 后查看实时数据库 `agent_traces` 观测面板。
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
            {/* 4 KPI Cards */}
            {metrics && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
                <div className="rounded border border-surface-700 bg-surface-850 p-3">
                  <div className="text-[11px] text-zinc-400">总调用量 / 状态分布</div>
                  <div className="text-xl font-mono font-semibold text-zinc-100 mt-1 tabular-nums">
                    {metrics.total_traces}
                  </div>
                  <div className="text-[10px] font-mono text-zinc-400 mt-1 flex gap-2">
                    <span className="text-emerald-400">成功 {metrics.success_count}</span>
                    <span className="text-amber-400">降级 {metrics.fallback_count}</span>
                    <span className="text-rose-400">失败 {metrics.error_count + metrics.timeout_count}</span>
                  </div>
                </div>

                <div className="rounded border border-surface-700 bg-surface-850 p-3">
                  <div className="text-[11px] text-zinc-400 flex items-center gap-1">
                    <Clock className="w-3 h-3 text-violet-400" /> 响应延迟 P50 / P95
                  </div>
                  <div className="text-xl font-mono font-semibold text-violet-300 mt-1 tabular-nums">
                    {metrics.p50_latency_ms} / {metrics.p95_latency_ms} ms
                  </div>
                  <div className="text-[10px] font-mono text-zinc-400 mt-1 tabular-nums">
                    LLM 均耗 {metrics.avg_llm_latency_ms}ms · Tool 均耗 {metrics.avg_tool_latency_ms}ms
                  </div>
                </div>

                <div className="rounded border border-surface-700 bg-surface-850 p-3">
                  <div className="text-[11px] text-zinc-400 flex items-center gap-1">
                    <Cpu className="w-3 h-3 text-sky-400" /> Token 累计消耗
                  </div>
                  <div className="text-xl font-mono font-semibold text-sky-300 mt-1 tabular-nums">
                    {metrics.total_tokens.toLocaleString()}
                  </div>
                  <div className="text-[10px] font-mono text-zinc-400 mt-1 tabular-nums">
                    Prompt {metrics.total_prompt_tokens} · Completion {metrics.total_completion_tokens}
                  </div>
                </div>

                <div className="rounded border border-surface-700 bg-surface-850 p-3">
                  <div className="text-[11px] text-zinc-400">人工反馈好评率</div>
                  <div className="text-xl font-mono font-semibold text-emerald-300 mt-1 tabular-nums">
                    {metrics.satisfaction_rate !== null
                      ? `${Math.round(metrics.satisfaction_rate * 100)}%`
                      : '暂无评价'}
                  </div>
                  <div className="text-[10px] font-mono text-zinc-400 mt-1 flex items-center gap-2.5">
                    <span className="inline-flex items-center gap-1 text-emerald-400">
                      <ThumbsUp className="w-3 h-3" /> {metrics.thumbs_up}
                    </span>
                    <span className="inline-flex items-center gap-1 text-rose-400">
                      <ThumbsDown className="w-3 h-3" /> {metrics.thumbs_down}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Tool Hit Distribution */}
            {metrics && metrics.tool_distribution.length > 0 && (
              <div className="rounded border border-surface-700 bg-surface-850 p-3">
                <div className="text-xs font-medium text-zinc-300 mb-2 flex items-center gap-1.5">
                  <Wrench className="w-3.5 h-3.5 text-violet-400" />
                  核心 Tool 命中分布与平均耗时
                </div>
                <div className="space-y-2">
                  {metrics.tool_distribution.map((item) => {
                    const pct = Math.max(Math.round((item.count / maxToolHits) * 100), 6);
                    return (
                      <div key={item.name} className="flex items-center gap-3 text-[11px] font-mono">
                        <span className="w-40 text-violet-300 shrink-0">{item.name}</span>
                        <div className="flex-1 h-2 rounded bg-surface-950 overflow-hidden border border-surface-700">
                          <div
                            className="h-full bg-gradient-to-r from-violet-600 to-sky-400"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className="w-28 text-right text-zinc-300 shrink-0 tabular-nums">
                          {item.count} 次 · {item.avg_latency_ms}ms
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Trace Table */}
            <div className="rounded border border-surface-700 bg-surface-850 overflow-hidden">
              <div className="px-3 py-2 border-b border-surface-700 flex items-center justify-between">
                <span className="text-xs font-medium text-zinc-300">
                  调用链路明细（Traces · {traces.length}）
                </span>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="rounded bg-surface-900 border border-surface-700 px-2 py-0.5 text-[11px] text-zinc-300"
                >
                  <option value="">全部状态</option>
                  <option value="success">成功 (success)</option>
                  <option value="fallback">规则降级 (fallback)</option>
                  <option value="timeout">超时 (timeout)</option>
                  <option value="error">错误 (error)</option>
                </select>
              </div>

              <div className="divide-y divide-surface-700/70">
                {traces.length === 0 ? (
                  <div className="p-6 text-center text-xs text-zinc-500">暂无 Trace 记录</div>
                ) : (
                  traces.map((tr) => {
                    const expanded = expandedId === tr.id;
                    const st = STATUS_BADGE[tr.status] ?? STATUS_BADGE.success;
                    return (
                      <div key={tr.id} className="text-[11px]">
                        <button
                          type="button"
                          onClick={() => setExpandedId(expanded ? null : tr.id)}
                          className="w-full px-3 py-2 hover:bg-surface-800/70 flex items-center justify-between gap-3 text-left transition-colors"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {expanded ? (
                              <ChevronDown className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                            )}
                            <span className="font-mono text-[10px] text-zinc-500 shrink-0">
                              {tr.id.slice(0, 8)}
                            </span>
                            <span className={`text-[10px] px-1.5 py-0.5 rounded border shrink-0 ${st.cls}`}>
                              {st.label}
                            </span>
                            <span className="text-zinc-200 truncate">{tr.user_prompt}</span>
                          </div>
                          <div className="flex items-center gap-3 font-mono text-[10.5px] text-zinc-400 shrink-0 tabular-nums">
                            <span>{tr.tool_calls.length} tools</span>
                            <span>{tr.total_latency_ms}ms</span>
                            <span>{tr.total_tokens} tok</span>
                            <span className="w-5 flex justify-center">
                              {tr.feedback_score === 1 ? (
                                <ThumbsUp className="w-3 h-3 text-emerald-400" />
                              ) : tr.feedback_score === -1 ? (
                                <ThumbsDown className="w-3 h-3 text-rose-400" />
                              ) : (
                                <span className="text-zinc-600">-</span>
                              )}
                            </span>
                          </div>
                        </button>

                        {expanded && (
                          <div className="px-4 py-2.5 bg-surface-950/60 border-t border-surface-700/60 space-y-2 font-mono text-[10.5px]">
                            <div className="flex flex-wrap gap-4 text-zinc-400">
                              <span>trace_id: {tr.id}</span>
                              <span>provider: {tr.provider}/{tr.model_name}</span>
                              <span>LLM: {tr.llm_latency_ms}ms</span>
                              <span>Tool: {tr.tool_latency_ms}ms</span>
                            </div>
                            {tr.tool_calls.length > 0 && (
                              <div>
                                <div className="text-zinc-500 mb-1">Tool Calls:</div>
                                <pre className="p-2 rounded bg-surface-900 border border-surface-700 overflow-x-auto text-violet-200">
                                  {JSON.stringify(tr.tool_calls, null, 2)}
                                </pre>
                              </div>
                            )}
                            {tr.client_actions.length > 0 && (
                              <div>
                                <div className="text-zinc-500 mb-1">Client Actions (3D 联动):</div>
                                <pre className="p-2 rounded bg-surface-900 border border-surface-700 overflow-x-auto text-orange-200">
                                  {JSON.stringify(tr.client_actions, null, 2)}
                                </pre>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
