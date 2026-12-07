import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  CloudUpload,
  Loader2,
  PlayCircle,
  RefreshCw,
  X,
  XCircle,
} from 'lucide-react';
import { apiClient, type ApiIngestJob } from '@/services/apiClient';
import { useAuthStore } from '@/store/useAuthStore';
import { useEpisodeStore } from '@/store/useEpisodeStore';

interface UploadIngestModalProps {
  open: boolean;
  onClose: () => void;
}

const JOB_STATUS_ZH: Record<string, { label: string; cls: string }> = {
  queued: { label: '排队中', cls: 'bg-zinc-700/40 text-zinc-300 border-zinc-600/40' },
  parsing: { label: '格式解析', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/35' },
  transcoding: { label: '短 GOP 转码', cls: 'bg-violet-500/15 text-violet-300 border-violet-500/35' },
  prechecking: { label: '自动预检', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/35' },
  ready: { label: '入湖就绪', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' },
  failed: { label: '失败', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/35' },
};

async function computeFileSha256(file: File): Promise<string | undefined> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return undefined;
  try {
    const ab = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', ab);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return undefined;
  }
}

export function UploadIngestModal({ open, onClose }: UploadIngestModalProps) {
  const mode = useAuthStore((s) => s.mode);
  const token = useAuthStore((s) => s.token);
  const activeMeta = useEpisodeStore((s) => s.activeMeta);
  const refreshCatalog = useEpisodeStore((s) => s.refreshCatalog);
  const loadEpisodeById = useEpisodeStore((s) => s.loadEpisodeById);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [episodeCode, setEpisodeCode] = useState('');
  const [datasetName, setDatasetName] = useState('episcope/uploaded_teleop');
  const [taskName, setTaskName] = useState('桌面抓取遥操作录包');
  const [fps, setFps] = useState('30');
  const [cameraName, setCameraName] = useState('top');

  const [uploading, setUploading] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState('');
  const [uploadPct, setUploadPct] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [jobs, setJobs] = useState<ApiIngestJob[]>([]);

  const fileRef = useRef<HTMLInputElement | null>(null);

  const loadJobs = useCallback(async () => {
    if (mode !== 'api' || !token) return;
    try {
      const list = await apiClient.fetchIngestJobs(token);
      setJobs(list);
    } catch {
      // ignore transient poll errors
    }
  }, [mode, token]);

  useEffect(() => {
    if (!open) return;
    void loadJobs();
    const timer = window.setInterval(() => {
      void loadJobs();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [open, loadJobs]);

  if (!open) return null;

  const isMp4 = Boolean(selectedFile?.name.toLowerCase().endsWith('.mp4'));

  const handleStartUpload = async () => {
    if (!selectedFile || mode !== 'api' || !token) return;
    setUploading(true);
    setError(null);
    setUploadPct(5);
    setUploadProgressText('正在计算文件 SHA-256 指纹（支持秒传去重）...');

    try {
      const sha256 = await computeFileSha256(selectedFile);
      const chunkSize = 512 * 1024; // 512KB chunks for clear multipart progress

      const init = await apiClient.initMultipartUpload(token, {
        filename: selectedFile.name,
        content_type: selectedFile.type || 'application/octet-stream',
        total_size: selectedFile.size,
        chunk_size: chunkSize,
        sha256,
        episode_code: episodeCode.trim() || undefined,
        dataset_name: datasetName.trim() || 'episcope/uploaded',
        task_name: taskName.trim() || selectedFile.name,
        fps: Number.parseFloat(fps) || 30,
        attach_to_episode_id: isMp4 && activeMeta ? activeMeta.episodeId : undefined,
        camera_name: isMp4 ? cameraName : undefined,
      });

      if (init.deduplicated) {
        setUploadPct(85);
        setUploadProgressText('命中 SHA-256 秒传去重，直接进入异步入湖管线...');
      } else {
        const uploadedSet = new Set(init.uploaded_part_numbers);
        for (let partNum = 1; partNum <= init.total_parts; partNum++) {
          if (uploadedSet.has(partNum)) continue;
          const start = (partNum - 1) * init.chunk_size;
          const end = Math.min(start + init.chunk_size, selectedFile.size);
          setUploadProgressText(`正在分片上传 ${partNum} / ${init.total_parts} ...`);
          await apiClient.putUploadPart(
            token,
            init.upload_id,
            partNum,
            selectedFile.slice(start, end),
          );
          setUploadPct(Math.round((partNum / init.total_parts) * 85));
        }
      }

      setUploadProgressText('分片上传完成，合并对象并触发异步入湖管线...');
      await apiClient.completeMultipartUpload(token, init.upload_id);
      setUploadPct(100);
      setUploadProgressText('已投递后台异步处理（格式解析 / 短 GOP 转码 / PyArrow 预检）');
      setSelectedFile(null);
      await loadJobs();
      await refreshCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : '分片上传失败');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-lg bg-surface-900 border border-surface-700 shadow-2xl overflow-hidden">
        <div className="px-4 py-2.5 bg-surface-850 border-b border-surface-700 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <CloudUpload className="w-4 h-4 text-violet-400" />
            <span>云端分片上传与异步入湖管线（Multipart Ingest）</span>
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
          <div className="p-6 text-center text-xs text-zinc-400">
            云端分片上传需要连接在线 API（离线模式可直接拖拽本地文件到画布秒开）。
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
            {/* Upload Dropzone */}
            <div
              onClick={() => fileRef.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const f = e.dataTransfer.files?.[0];
                if (f) setSelectedFile(f);
              }}
              className="border-2 border-dashed border-surface-600 hover:border-violet-500/70 rounded-lg p-5 text-center cursor-pointer bg-surface-950/50 transition-colors"
            >
              <CloudUpload className="w-6 h-6 text-violet-400 mx-auto mb-1.5" />
              <div className="text-xs font-medium text-zinc-200">
                {selectedFile
                  ? `已选择：${selectedFile.name} (${(selectedFile.size / 1024).toFixed(1)} KB)`
                  : '选择或拖入 .parquet / .mcap（ROS 2 自动转 Parquet 入湖）或 .mp4（挂载至当前轨迹并短 GOP 转码）'}
              </div>
              <div className="text-[10.5px] font-mono text-zinc-500 mt-1">
                支持 SHA-256 秒传去重 · 512KB 分片断点续传 · ROS 2 MCAP 归一化 · PyArrow 自动预检
              </div>
              <input
                ref={fileRef}
                type="file"
                accept=".parquet,.mcap,.mp4"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) setSelectedFile(f);
                }}
              />
            </div>

            {/* Metadata Form */}
            <div className="grid grid-cols-2 gap-2 text-xs">
              {isMp4 ? (
                <>
                  <div className="col-span-1">
                    <label className="text-[10.5px] text-zinc-400">挂载目标轨迹</label>
                    <div className="mt-0.5 px-2.5 py-1.5 rounded bg-surface-950 border border-surface-700 font-mono text-violet-300">
                      {activeMeta?.episodeCode ?? '请先打开一条 Episode'}
                    </div>
                  </div>
                  <div className="col-span-1">
                    <label className="text-[10.5px] text-zinc-400">相机视角名称</label>
                    <select
                      value={cameraName}
                      onChange={(e) => setCameraName(e.target.value)}
                      className="mt-0.5 w-full rounded bg-surface-950 border border-surface-700 px-2.5 py-1.5 text-zinc-100"
                    >
                      <option value="top">顶视相机 (top)</option>
                      <option value="wrist">腕部相机 (wrist)</option>
                      <option value="front">前视相机 (front)</option>
                    </select>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <label className="text-[10.5px] text-zinc-400">Episode 编号（留空自动生成）</label>
                    <input
                      type="text"
                      value={episodeCode}
                      onChange={(e) => setEpisodeCode(e.target.value)}
                      placeholder="例如 EP-2026-0101"
                      className="mt-0.5 w-full rounded bg-surface-950 border border-surface-700 px-2.5 py-1.5 font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
                    />
                  </div>
                  <div>
                    <label className="text-[10.5px] text-zinc-400">所属数据集</label>
                    <input
                      type="text"
                      value={datasetName}
                      onChange={(e) => setDatasetName(e.target.value)}
                      className="mt-0.5 w-full rounded bg-surface-950 border border-surface-700 px-2.5 py-1.5 font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
                    />
                  </div>
                  <div>
                    <label className="text-[10.5px] text-zinc-400">任务名称</label>
                    <input
                      type="text"
                      value={taskName}
                      onChange={(e) => setTaskName(e.target.value)}
                      className="mt-0.5 w-full rounded bg-surface-950 border border-surface-700 px-2.5 py-1.5 text-zinc-100 focus:outline-none focus:border-violet-500"
                    />
                  </div>
                  <div>
                    <label className="text-[10.5px] text-zinc-400">采样频率 (Hz)</label>
                    <input
                      type="number"
                      value={fps}
                      onChange={(e) => setFps(e.target.value)}
                      className="mt-0.5 w-full rounded bg-surface-950 border border-surface-700 px-2.5 py-1.5 font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
                    />
                  </div>
                </>
              )}
            </div>

            {uploadProgressText && (
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] font-mono text-zinc-300">
                  <span>{uploadProgressText}</span>
                  <span>{uploadPct}%</span>
                </div>
                <div className="h-1.5 rounded bg-surface-950 overflow-hidden border border-surface-700">
                  <div
                    className="h-full bg-gradient-to-r from-violet-600 to-sky-400 transition-all"
                    style={{ width: `${uploadPct}%` }}
                  />
                </div>
              </div>
            )}

            {error && (
              <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded px-2.5 py-1.5">
                {error}
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                disabled={!selectedFile || uploading}
                onClick={() => void handleStartUpload()}
                className="px-4 py-1.5 rounded bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-white text-xs font-medium inline-flex items-center gap-1.5"
              >
                {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CloudUpload className="w-3.5 h-3.5" />}
                <span>{uploading ? '上传处理中...' : '开始分片上传并入湖'}</span>
              </button>
            </div>

            {/* Async Ingest Jobs Table */}
            <div className="rounded border border-surface-700 bg-surface-850 overflow-hidden">
              <div className="px-3 py-1.5 border-b border-surface-700 flex items-center justify-between text-xs">
                <span className="font-medium text-zinc-300">后台异步入湖队列（{jobs.length}）</span>
                <button
                  type="button"
                  onClick={() => void loadJobs()}
                  className="inline-flex items-center gap-1 text-[10.5px] text-zinc-400 hover:text-zinc-200"
                >
                  <RefreshCw className="w-3 h-3" /> 刷新
                </button>
              </div>
              <div className="divide-y divide-surface-700/60 max-h-48 overflow-y-auto">
                {jobs.length === 0 ? (
                  <div className="p-4 text-center text-[11px] text-zinc-500">暂无后台入湖任务</div>
                ) : (
                  jobs.map((job) => {
                    const st = JOB_STATUS_ZH[job.status] ?? JOB_STATUS_ZH.queued;
                    return (
                      <div
                        key={job.id}
                        className="px-3 py-2 flex items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            {job.status === 'ready' ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            ) : job.status === 'failed' ? (
                              <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                            ) : (
                              <Loader2 className="w-3.5 h-3.5 text-violet-400 animate-spin shrink-0" />
                            )}
                            <span className="font-mono font-medium text-zinc-200">
                              {job.episode_code}
                            </span>
                            <span className={`text-[9.5px] px-1.5 py-0 rounded border ${st.cls}`}>
                              {st.label} · {job.progress_pct}%
                            </span>
                          </div>
                          <div className="text-[10.5px] text-zinc-400 truncate mt-0.5">
                            {job.stage_message}
                          </div>
                        </div>
                        {job.status === 'ready' && job.episode_id && (
                          <button
                            type="button"
                            onClick={async () => {
                              await refreshCatalog();
                              await loadEpisodeById(job.episode_id!);
                              onClose();
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-violet-600/20 hover:bg-violet-600/35 border border-violet-500/40 text-violet-200 text-[10.5px] shrink-0"
                          >
                            <PlayCircle className="w-3 h-3" /> 打开
                          </button>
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
