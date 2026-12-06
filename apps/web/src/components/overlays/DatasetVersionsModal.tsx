import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, GitCompare, Lock, Package, Plus, X } from 'lucide-react';
import {
  apiClient,
  type ApiDatasetVersion,
  type ApiDatasetVersionDiff,
  type QAStatus,
} from '@/services/apiClient';
import { useAuthStore } from '@/store/useAuthStore';

interface DatasetVersionsModalProps {
  open: boolean;
  onClose: () => void;
}

export function DatasetVersionsModal({ open, onClose }: DatasetVersionsModalProps) {
  const mode = useAuthStore((s) => s.mode);
  const token = useAuthStore((s) => s.token);

  const [versions, setVersions] = useState<ApiDatasetVersion[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [baseDiffId, setBaseDiffId] = useState('');
  const [targetDiffId, setTargetDiffId] = useState('');
  const [diffResult, setDiffResult] = useState<ApiDatasetVersionDiff | null>(null);

  const [newName, setNewName] = useState('franka-pick-place');
  const [newTag, setNewTag] = useState('v1.1-clean');
  const [newDesc, setNewDesc] = useState('通过质检审核的训练子集不可变快照');
  const [newQaFilter, setNewQaFilter] = useState<QAStatus | ''>('approved');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedSdk, setCopiedSdk] = useState(false);

  const loadVersions = useCallback(async () => {
    if (mode !== 'api' || !token) return;
    try {
      const list = await apiClient.fetchDatasetVersions(token);
      setVersions(list);
      if (list.length > 0 && !selectedId) {
        setSelectedId(list[0].id);
      }
      if (list.length >= 2 && !baseDiffId) {
        setBaseDiffId(list[1].id);
        setTargetDiffId(list[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载版本列表失败');
    }
  }, [mode, token, selectedId, baseDiffId]);

  useEffect(() => {
    if (open) {
      void loadVersions();
    }
  }, [open, loadVersions]);

  if (!open) return null;

  const selectedVersion = versions.find((v) => v.id === selectedId) ?? versions[0] ?? null;
  const sdkSnippet = selectedVersion
    ? `from episcope import EpiScopeClient\n\nclient = EpiScopeClient("${window.location.origin}", email="algo@episcope.dev", password="EpiScope123!")\nds = client.load_dataset_version("${selectedVersion.id}")\nprint(f"加载 {ds.name}@{ds.version_tag}: {ds.episode_count} 条轨迹, {ds.total_frames} 帧")\nds.download_to_dir("./train_data/${selectedVersion.version_tag}")`
    : '';

  const handleCreate = async () => {
    if (mode !== 'api' || !token) return;
    setCreating(true);
    setError(null);
    try {
      const created = await apiClient.createDatasetVersion(token, {
        name: newName,
        version_tag: newTag,
        description: newDesc,
        qa_status: newQaFilter || null,
      });
      setSelectedId(created.id);
      setNewTag(`v1.${versions.length + 2}-clean`);
      await loadVersions();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建数据集版本失败');
    } finally {
      setCreating(false);
    }
  };

  const handleDiff = async () => {
    if (mode !== 'api' || !token || !baseDiffId || !targetDiffId) return;
    setError(null);
    try {
      const res = await apiClient.diffDatasetVersions(token, baseDiffId, targetDiffId);
      setDiffResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '版本 Diff 失败');
    }
  };

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-4xl max-h-[86vh] flex flex-col rounded-lg bg-surface-900 border border-surface-700 shadow-2xl overflow-hidden">
        <div className="px-4 py-2.5 bg-surface-850 border-b border-surface-700 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <Package className="w-4 h-4 text-violet-400" />
            <span>不可变训练集版本与 Python SDK 中心（Dataset Versioning）</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-surface-700"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {mode !== 'api' ? (
          <div className="p-8 text-center text-xs text-zinc-400">
            请连接在线 API 后管理不可变训练数据集版本与 Python SDK 接入代码。
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto p-4 grid grid-cols-1 md:grid-cols-12 gap-4">
            {/* Left: Version List + Freeze New Version */}
            <div className="md:col-span-5 space-y-3">
              <div className="rounded border border-surface-700 bg-surface-850 p-3 space-y-2 text-xs">
                <div className="font-medium text-zinc-200 flex items-center gap-1.5">
                  <Plus className="w-3.5 h-3.5 text-violet-400" /> 冻结发布新版本快照
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="数据集名称"
                    className="rounded bg-surface-950 border border-surface-700 px-2 py-1 font-mono text-[11px] text-zinc-100"
                  />
                  <input
                    type="text"
                    value={newTag}
                    onChange={(e) => setNewTag(e.target.value)}
                    placeholder="版本号 v1.1"
                    className="rounded bg-surface-950 border border-surface-700 px-2 py-1 font-mono text-[11px] text-zinc-100"
                  />
                </div>
                <select
                  value={newQaFilter}
                  onChange={(e) => setNewQaFilter(e.target.value as QAStatus | '')}
                  className="w-full rounded bg-surface-950 border border-surface-700 px-2 py-1 text-[11px] text-zinc-200"
                >
                  <option value="approved">仅纳入「已通过 (approved)」轨迹（推荐）</option>
                  <option value="in_review">纳入「复核中 (in_review)」轨迹</option>
                  <option value="">纳入全部状态轨迹</option>
                </select>
                <input
                  type="text"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="版本说明..."
                  className="w-full rounded bg-surface-950 border border-surface-700 px-2 py-1 text-[11px] text-zinc-200"
                />
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => void handleCreate()}
                  className="w-full py-1.5 rounded bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-white font-medium text-xs"
                >
                  {creating ? '冻结计算 SHA-256 中...' : '冻结生成不可变版本'}
                </button>
              </div>

              {error && (
                <div className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded px-2.5 py-1.5">
                  {error}
                </div>
              )}

              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-zinc-400">
                  已发布版本（{versions.length}）
                </div>
                {versions.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => setSelectedId(v.id)}
                    className={`w-full text-left p-2.5 rounded border transition-colors ${
                      selectedVersion?.id === v.id
                        ? 'bg-violet-500/15 border-violet-500/50'
                        : 'bg-surface-850 border-surface-700 hover:border-surface-600'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono text-xs font-semibold text-zinc-100">
                        {v.name}@{v.version_tag}
                      </span>
                      <span className="inline-flex items-center gap-0.5 text-[9.5px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                        <Lock className="w-2.5 h-2.5" /> Frozen
                      </span>
                    </div>
                    <div className="text-[10.5px] text-zinc-400 mt-0.5 truncate">{v.description}</div>
                    <div className="flex items-center gap-3 mt-1 font-mono text-[10px] text-zinc-500 tabular-nums">
                      <span>{v.episode_count} 条轨迹</span>
                      <span>{v.total_frames} 帧</span>
                      <span>{v.total_duration_sec.toFixed(1)}s</span>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* Right: Selected Version SDK Snippet + Version Diff */}
            <div className="md:col-span-7 space-y-3">
              {selectedVersion && (
                <div className="rounded border border-surface-700 bg-surface-850 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-zinc-100 font-mono">
                      {selectedVersion.name}@{selectedVersion.version_tag}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(sdkSnippet);
                        setCopiedSdk(true);
                        setTimeout(() => setCopiedSdk(false), 1500);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-surface-900 hover:bg-surface-800 border border-surface-700 text-[10.5px] text-violet-300"
                    >
                      {copiedSdk ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedSdk ? '已复制 Python SDK 代码' : '复制 SDK 代码'}</span>
                    </button>
                  </div>
                  <div className="text-[10.5px] font-mono text-zinc-400 break-all">
                    Manifest SHA-256: <span className="text-sky-300">{selectedVersion.manifest_sha256}</span>
                  </div>
                  <pre className="p-2.5 rounded bg-surface-950 border border-surface-700 font-mono text-[10.5px] text-violet-200 overflow-x-auto leading-relaxed">
                    {sdkSnippet}
                  </pre>
                </div>
              )}

              {/* Version Diff Comparator */}
              <div className="rounded border border-surface-700 bg-surface-850 p-3 space-y-2.5 text-xs">
                <div className="font-medium text-zinc-200 flex items-center gap-1.5">
                  <GitCompare className="w-3.5 h-3.5 text-violet-400" />
                  版本间 Diff 对比（血缘与增量变更）
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={baseDiffId}
                    onChange={(e) => setBaseDiffId(e.target.value)}
                    className="flex-1 rounded bg-surface-950 border border-surface-700 px-2 py-1 font-mono text-[11px] text-zinc-200"
                  >
                    <option value="">选择基线版本 Base...</option>
                    {versions.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}@{v.version_tag}
                      </option>
                    ))}
                  </select>
                  <span className="text-zinc-500">→</span>
                  <select
                    value={targetDiffId}
                    onChange={(e) => setTargetDiffId(e.target.value)}
                    className="flex-1 rounded bg-surface-950 border border-surface-700 px-2 py-1 font-mono text-[11px] text-zinc-200"
                  >
                    <option value="">选择目标版本 Target...</option>
                    {versions.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}@{v.version_tag}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!baseDiffId || !targetDiffId}
                    onClick={() => void handleDiff()}
                    className="px-3 py-1 rounded bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-white text-[11px]"
                  >
                    对比
                  </button>
                </div>

                {diffResult && (
                  <div className="rounded bg-surface-950 border border-surface-700 p-2.5 space-y-1.5 font-mono text-[10.5px]">
                    <div className="flex gap-4 text-zinc-300">
                      <span>未变更: {diffResult.unchanged_count} 条</span>
                      <span className="text-emerald-400">
                        帧数变化: {diffResult.frame_delta >= 0 ? '+' : ''}
                        {diffResult.frame_delta}
                      </span>
                      <span className="text-sky-300">
                        时长变化: {diffResult.duration_delta_sec >= 0 ? '+' : ''}
                        {diffResult.duration_delta_sec}s
                      </span>
                    </div>
                    {diffResult.added_episodes.length > 0 && (
                      <div className="text-emerald-300">
                        + 新增轨迹：{diffResult.added_episodes.join(', ')}
                      </div>
                    )}
                    {diffResult.removed_episodes.length > 0 && (
                      <div className="text-rose-300">
                        - 移除轨迹：{diffResult.removed_episodes.join(', ')}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
