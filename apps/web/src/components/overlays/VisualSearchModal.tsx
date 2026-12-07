import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Crosshair,
  Eye,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { masterClock } from '@/core/MasterClock';
import {
  apiClient,
  type ApiFrameSearchResponse,
  type ApiVlmQaJob,
} from '@/services/apiClient';
import { useAuthStore } from '@/store/useAuthStore';
import { useEpisodeStore } from '@/store/useEpisodeStore';

interface VisualSearchModalProps {
  open: boolean;
  onClose: () => void;
}

const EXAMPLE_QUERIES = [
  '关节速度突变或碰撞风险',
  '采样掉帧异常时刻',
  '夹爪滑脱或跟踪滞后',
  '抽屉拉取偏移',
  '高质量平稳放置基准',
];

const ISSUE_LABELS: Record<string, string> = {
  collision_or_jerk_risk: '末端冲击 / 碰撞风险',
  visual_discontinuity: '画面掉帧不连续',
  grasp_slip_or_lag: '抓取滑脱 / 跟踪滞后',
  grasp_verified_ok: '抓取动作视觉通过',
};

export function VisualSearchModal({ open, onClose }: VisualSearchModalProps) {
  const token = useAuthStore((s) => s.token);
  const mode = useAuthStore((s) => s.mode);
  const activeMeta = useEpisodeStore((s) => s.activeMeta);
  const activeEpisodeId = useEpisodeStore((s) => s.activeEpisodeId);
  const loadEpisodeById = useEpisodeStore((s) => s.loadEpisodeById);

  const [tab, setTab] = useState<'search' | 'vlm'>('search');
  const [query, setQuery] = useState('关节速度突变或碰撞风险');
  const [scopeCurrentOnly, setScopeCurrentOnly] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchResult, setSearchResult] = useState<ApiFrameSearchResponse | null>(null);

  const [vlmJobs, setVlmJobs] = useState<ApiVlmQaJob[]>([]);
  const [runningVlm, setRunningVlm] = useState(false);
  const [autoAnnotate, setAutoAnnotate] = useState(true);
  const [reindexing, setReindexing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const runSearch = useCallback(
    async (qText: string) => {
      if (!token || mode !== 'api' || !qText.trim()) return;
      setSearching(true);
      setErrorMsg(null);
      try {
        const res = await apiClient.searchVisualFrames(token, {
          query: qText.trim(),
          top_k: 10,
          episode_id: scopeCurrentOnly && activeEpisodeId ? activeEpisodeId : null,
        });
        setSearchResult(res);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '语义检索失败');
      } finally {
        setSearching(false);
      }
    },
    [token, mode, scopeCurrentOnly, activeEpisodeId],
  );

  const loadVlmJobs = useCallback(async () => {
    if (!token || mode !== 'api' || !activeEpisodeId) return;
    try {
      const jobs = await apiClient.fetchVlmJobs(token, activeEpisodeId);
      setVlmJobs(jobs);
    } catch {
      // ignore if offline/local episode
    }
  }, [token, mode, activeEpisodeId]);

  const didInitRef = useRef(false);

  useEffect(() => {
    if (!open) {
      didInitRef.current = false;
      return;
    }
    if (didInitRef.current || mode !== 'api' || !token) return;
    didInitRef.current = true;
    void runSearch('关节速度突变或碰撞风险');
    void loadVlmJobs();
  }, [open, mode, token, runSearch, loadVlmJobs]);

  if (!open) return null;

  const jumpToFrame = async (
    episodeId: string,
    timestampSec: number,
    jointName?: string | null,
    reason?: string,
  ) => {
    if (episodeId !== activeEpisodeId) {
      await loadEpisodeById(episodeId);
    }
    masterClock.pause();
    masterClock.seek(timestampSec);
    masterClock.setHighlight({
      jointName: jointName ?? null,
      reason: reason ?? `AI 视觉定位至 ${timestampSec.toFixed(2)}s`,
      timestampSec,
      zoomWindowSec: 3.0,
    });
    onClose();
  };

  const handleRunVlmQa = async () => {
    if (!token || !activeEpisodeId) return;
    setRunningVlm(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const job = await apiClient.runVlmQa(token, activeEpisodeId, {
        sample_fps: 1.0,
        auto_create_annotations: autoAnnotate,
      });
      setVlmJobs((prev) => [job, ...prev]);
      setStatusMsg(
        `VLM 拼图质检完成：抽帧 ${job.keyframes_sampled} 张，估算成本 ¥${job.estimated_cost_cny.toFixed(4)}`,
      );
      if (autoAnnotate) {
        await loadEpisodeById(activeEpisodeId);
      }
      void useAuthStore.getState().refreshQuota();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '执行 VLM 质检失败');
    } finally {
      setRunningVlm(false);
    }
  };

  const handleReindex = async () => {
    if (!token || !activeEpisodeId) return;
    setReindexing(true);
    setErrorMsg(null);
    try {
      const res = await apiClient.reindexEpisodeFrames(token, activeEpisodeId);
      setStatusMsg(`已为当前轨迹重建 ${res.indexed_count} 个多模态关键帧向量索引`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '重建向量索引失败');
    } finally {
      setReindexing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[200] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-4xl max-h-[86vh] flex flex-col rounded-xl bg-surface-900 border border-surface-600 shadow-2xl shadow-black/80 overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 bg-surface-950 border-b border-surface-700 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-md bg-fuchsia-500/15 border border-fuchsia-500/40 flex items-center justify-center">
              <Sparkles className="w-4 h-4 text-fuchsia-400" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                AI 多模态视觉中心 · 以文搜帧与 VLM 语义质检
              </h2>
              <p className="text-[11px] text-zinc-400">
                双语多模态向量检索定位精确帧 · 1 FPS 关键帧拼图低成本 VLM 质检（&lt; ¥0.02/条）
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-zinc-400 hover:text-zinc-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-5 bg-surface-950/60 border-b border-surface-700 flex items-center gap-1">
          <button
            type="button"
            onClick={() => setTab('search')}
            className={`inline-flex items-center gap-1.5 px-3 py-2.5 text-xs font-medium border-b-2 transition-colors ${
              tab === 'search'
                ? 'border-fuchsia-500 text-fuchsia-200'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Search className="w-3.5 h-3.5" />
            <span>自然语言以文搜帧</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('vlm')}
            className={`inline-flex items-center gap-1.5 px-3 py-2.5 text-xs font-medium border-b-2 transition-colors ${
              tab === 'vlm'
                ? 'border-fuchsia-500 text-fuchsia-200'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Eye className="w-3.5 h-3.5" />
            <span>VLM 视觉语义质检</span>
            {vlmJobs.length > 0 && (
              <span className="text-[10px] font-mono px-1.5 py-0 rounded bg-fuchsia-500/20 text-fuchsia-200">
                {vlmJobs.length}
              </span>
            )}
          </button>
        </div>

        {errorMsg && (
          <div className="mx-5 mt-3 px-3 py-2 rounded bg-rose-500/15 border border-rose-500/40 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}
        {statusMsg && (
          <div className="mx-5 mt-3 px-3 py-2 rounded bg-emerald-500/15 border border-emerald-500/40 text-xs text-emerald-200 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>{statusMsg}</span>
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {mode !== 'api' || !token ? (
            <div className="py-12 text-center text-xs text-zinc-400">
              请连接后端 API 服务后使用自然语言向量搜帧与 VLM 视觉语义质检功能。
            </div>
          ) : tab === 'search' ? (
            <div className="space-y-4">
              {/* Search Bar */}
              <div className="space-y-2">
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void runSearch(query);
                      }}
                      placeholder="输入自然语言描述，如「夹爪滑脱」「J3 速度突变碰撞」「抽屉拉取滞后」..."
                      className="w-full rounded-lg bg-surface-950 border border-surface-700 pl-9 pr-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-fuchsia-500"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={searching}
                    onClick={() => void runSearch(query)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-fuchsia-600 hover:bg-fuchsia-500 disabled:bg-surface-800 text-white text-xs font-medium"
                  >
                    {searching ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Search className="w-3.5 h-3.5" />
                    )}
                    <span>检索关键帧</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10.5px] text-zinc-500">快捷示例：</span>
                    {EXAMPLE_QUERIES.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => {
                          setQuery(q);
                          void runSearch(q);
                        }}
                        className="px-2 py-0.5 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-[10.5px] text-zinc-300"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={scopeCurrentOnly}
                      onChange={(e) => setScopeCurrentOnly(e.target.checked)}
                      className="accent-fuchsia-500"
                    />
                    <span>仅搜当前轨迹</span>
                  </label>
                </div>
              </div>

              {/* Results */}
              {searchResult && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11px] text-zinc-400">
                    <span>
                      检索结果：命中 <strong className="text-zinc-100">{searchResult.hits.length}</strong>{' '}
                      帧（总向量库 {searchResult.total_indexed_frames} 帧）
                    </span>
                    <span className="font-mono text-fuchsia-300">
                      余弦检索耗时 {searchResult.latency_ms.toFixed(2)} ms
                    </span>
                  </div>

                  <div className="space-y-2">
                    {searchResult.hits.map((hit) => {
                      const pct = Math.round(hit.similarity_score * 100);
                      return (
                        <div
                          key={hit.embedding_id}
                          className="p-3 rounded-lg bg-surface-950/80 border border-surface-700 hover:border-fuchsia-500/50 transition-colors flex items-start justify-between gap-3"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5 text-xs">
                              <span className="font-mono font-semibold text-fuchsia-300 px-1.5 py-0.5 rounded bg-fuchsia-500/15 border border-fuchsia-500/35">
                                相似度 {pct}%
                              </span>
                              <span className="font-mono text-zinc-100 font-medium">
                                {hit.episode_code}
                              </span>
                              <span className="font-mono text-sky-300">
                                {hit.timestamp_sec.toFixed(2)}s (F#{hit.frame_index})
                              </span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-850 text-zinc-400 border border-surface-700">
                                {hit.camera_name === 'wrist' ? '腕部相机' : '顶视相机'}
                              </span>
                            </div>
                            <div className="text-xs text-zinc-200">{hit.caption}</div>
                            <div className="flex flex-wrap items-center gap-1 pt-0.5">
                              <span className="text-[10px] text-zinc-500">{hit.task_name}</span>
                              {hit.semantic_tags.map((tg) => (
                                <span
                                  key={tg}
                                  className="text-[10px] font-mono px-1.5 py-0 rounded bg-surface-900 text-zinc-400 border border-surface-700/80"
                                >
                                  #{tg}
                                </span>
                              ))}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => void jumpToFrame(hit.episode_id, hit.timestamp_sec)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-medium shrink-0"
                          >
                            <Crosshair className="w-3.5 h-3.5" />
                            <span>定位 3D 视口</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* TAB 2: VLM SEMANTIC QA */
            <div className="space-y-4">
              <div className="p-4 rounded-lg bg-surface-950 border border-surface-700 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-zinc-100">
                    当前目标轨迹：{activeMeta?.episodeCode ?? '未选择'} ·{' '}
                    <span className="text-zinc-400 font-normal">{activeMeta?.taskName}</span>
                  </div>
                  <div className="text-[11px] text-zinc-400">
                    先由 CPU 数值预检锁定候选异常窗，再抽取 1 FPS 关键帧拼图进行 VLM 视觉语义判别（单条成本 &lt; ¥0.02）
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300 pt-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoAnnotate}
                      onChange={(e) => setAutoAnnotate(e.target.checked)}
                      className="accent-fuchsia-500"
                    />
                    <span>自动将高置信度视觉风险写入轨迹质检标注 (QA Annotations)</span>
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={reindexing || !activeEpisodeId}
                    onClick={() => void handleReindex()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-xs text-zinc-200"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${reindexing ? 'animate-spin' : ''}`} />
                    <span>重建向量索引</span>
                  </button>
                  <button
                    type="button"
                    disabled={runningVlm || !activeEpisodeId}
                    onClick={() => void handleRunVlmQa()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-fuchsia-600 hover:bg-fuchsia-500 disabled:bg-surface-800 text-white text-xs font-medium"
                  >
                    {runningVlm ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>执行 VLM 视觉质检</span>
                  </button>
                </div>
              </div>

              {vlmJobs.length === 0 ? (
                <div className="py-10 text-center text-xs text-zinc-500">
                  当前轨迹尚未执行 VLM 视觉语义质检，点击右上角「执行 VLM 视觉质检」即可开始。
                </div>
              ) : (
                <div className="space-y-3">
                  {vlmJobs.map((job) => (
                    <div
                      key={job.id}
                      className="p-4 rounded-lg bg-surface-950/70 border border-surface-700 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {job.task_success_pred ? (
                            <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                              <CheckCircle2 className="w-3 h-3" /> 任务闭环预测：成功
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/35">
                              <AlertTriangle className="w-3 h-3" /> 任务闭环预测：存在风险
                            </span>
                          )}
                          <span className="text-[11px] font-mono text-zinc-400">
                            置信度 {(job.confidence_score * 100).toFixed(1)}%
                          </span>
                          <span className="text-[11px] font-mono text-zinc-400">
                            抽帧 {job.keyframes_sampled} 张
                          </span>
                          <span className="text-[11px] font-mono text-emerald-300">
                            成本 ¥{job.estimated_cost_cny.toFixed(4)}
                          </span>
                        </div>
                        <span className="text-[10.5px] font-mono text-zinc-500">
                          {job.model_name}
                        </span>
                      </div>

                      <div className="text-xs text-zinc-200 leading-relaxed">{job.summary}</div>

                      {job.detected_issues.length > 0 && (
                        <div className="space-y-1.5 pt-1 border-t border-surface-800">
                          {job.detected_issues.map((iss, idx) => (
                            <div
                              key={`${job.id}-${idx}`}
                              className="p-2.5 rounded bg-surface-900 border border-surface-700/80 flex items-center justify-between gap-3"
                            >
                              <div className="min-w-0 space-y-0.5">
                                <div className="flex items-center gap-1.5 text-[11px]">
                                  <span
                                    className={`px-1.5 py-0 rounded border ${
                                      iss.severity === 'error'
                                        ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                                        : iss.severity === 'warn'
                                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                                          : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                                    }`}
                                  >
                                    {ISSUE_LABELS[iss.issue_type] ?? iss.issue_type}
                                  </span>
                                  <span className="font-mono text-sky-300">
                                    {iss.timestamp_sec.toFixed(2)}s (F#{iss.frame_index})
                                  </span>
                                  {iss.joint_name && (
                                    <span className="font-mono text-violet-300">
                                      {iss.joint_name}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11.5px] text-zinc-300">{iss.description}</div>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  void jumpToFrame(
                                    job.episode_id,
                                    iss.timestamp_sec,
                                    iss.joint_name,
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-surface-850 hover:bg-violet-600 text-zinc-200 hover:text-white border border-surface-700 text-[10.5px] shrink-0 transition-colors"
                              >
                                <Crosshair className="w-3 h-3" /> 跳转该帧
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
