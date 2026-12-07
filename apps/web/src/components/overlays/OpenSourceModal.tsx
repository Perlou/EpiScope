import { useRef, useState } from 'react';
import {
  Cloud,
  FileArchive,
  FolderOpen,
  Radio,
  Sparkles,
  Upload,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useAuthStore } from '@/store/useAuthStore';
import { useEpisodeStore } from '@/store/useEpisodeStore';
import { useStudioStore } from '@/store/useStudioStore';

type SourceTab = 'local' | 'live' | 'cloud';

export function OpenSourceModal() {
  const show = useStudioStore((s) => s.showOpenSourceModal);
  const setShow = useStudioStore((s) => s.setShowOpenSourceModal);
  const openingLocal = useStudioStore((s) => s.openingLocal);
  const localOpenError = useStudioStore((s) => s.localOpenError);
  const openLocalFiles = useStudioStore((s) => s.openLocalFiles);
  const openSampleMcapRecording = useStudioStore((s) => s.openSampleMcapRecording);
  const liveState = useStudioStore((s) => s.liveState);
  const liveInfo = useStudioStore((s) => s.liveInfo);
  const liveUrl = useStudioStore((s) => s.liveUrl);
  const connectFoxgloveWs = useStudioStore((s) => s.connectFoxgloveWs);
  const startSimulatedLive = useStudioStore((s) => s.startSimulatedLive);
  const disconnectLive = useStudioStore((s) => s.disconnectLive);

  const setShowLoginModal = useAuthStore((s) => s.setShowLoginModal);
  const refreshCatalog = useEpisodeStore((s) => s.refreshCatalog);

  const [tab, setTab] = useState<SourceTab>('local');
  const [wsInput, setWsInput] = useState(liveUrl);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  if (!show) return null;

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-xl rounded-lg bg-surface-900 border border-surface-700 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 bg-surface-850 border-b border-surface-700 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <FolderOpen className="w-4 h-4 text-violet-400" />
            <span>打开数据源（Open Data Source）</span>
          </div>
          <button
            type="button"
            onClick={() => setShow(false)}
            className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-surface-700"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Foxglove-style Source Tabs */}
        <div className="grid grid-cols-3 border-b border-surface-700 bg-surface-950/60 text-xs">
          <button
            type="button"
            onClick={() => setTab('local')}
            className={`py-2.5 flex items-center justify-center gap-1.5 border-b-2 transition-colors ${
              tab === 'local'
                ? 'border-violet-500 text-zinc-100 bg-surface-900 font-medium'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <FileArchive className="w-3.5 h-3.5" /> 本地文件直开
          </button>
          <button
            type="button"
            onClick={() => setTab('live')}
            className={`py-2.5 flex items-center justify-center gap-1.5 border-b-2 transition-colors ${
              tab === 'live'
                ? 'border-violet-500 text-zinc-100 bg-surface-900 font-medium'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Radio className="w-3.5 h-3.5" /> 真机实时流 (WS)
          </button>
          <button
            type="button"
            onClick={() => setTab('cloud')}
            className={`py-2.5 flex items-center justify-center gap-1.5 border-b-2 transition-colors ${
              tab === 'cloud'
                ? 'border-violet-500 text-zinc-100 bg-surface-900 font-medium'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Cloud className="w-3.5 h-3.5" /> 云端数据平台
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-3">
          {tab === 'local' && (
            <>
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (e.dataTransfer.files.length > 0) {
                    void openLocalFiles(e.dataTransfer.files);
                  }
                }}
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-surface-600 hover:border-violet-500/70 rounded-lg p-6 text-center cursor-pointer bg-surface-950/50 transition-colors"
              >
                <Upload className="w-7 h-7 text-violet-400 mx-auto mb-2" />
                <div className="text-xs font-medium text-zinc-200">
                  点击选择或直接拖入本地机器人数据文件（纯浏览器端零上传解析）
                </div>
                <div className="text-[11px] text-zinc-500 mt-1 font-mono">
                  支持 .mcap (Foxglove/ROS 2) · .parquet (LeRobot v2) · .urdf + .stl · .mp4
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".mcap,.parquet,.urdf,.stl,.mp4,.webm"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files && e.target.files.length > 0) {
                      void openLocalFiles(e.target.files);
                    }
                  }}
                />
              </div>

              <div className="flex items-center justify-between gap-2 p-2.5 rounded bg-surface-850 border border-surface-700 text-xs">
                <div>
                  <div className="text-zinc-200 font-medium flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-violet-400" />
                    手头没有 MCAP 文件？一键体验真实二进制 `.mcap` 解码
                  </div>
                  <div className="text-[10.5px] text-zinc-400 mt-0.5">
                    使用官方 `@mcap/core` 当场生成标准 ROS 2 MCAP 录包并走完整 Web Worker 解析链路
                  </div>
                </div>
                <button
                  type="button"
                  disabled={openingLocal}
                  onClick={() => void openSampleMcapRecording()}
                  className="px-3 py-1.5 rounded bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-white text-xs font-medium shrink-0"
                >
                  {openingLocal ? '解析中...' : '加载示例 MCAP'}
                </button>
              </div>

              {localOpenError && (
                <div className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2.5 py-1.5">
                  {localOpenError}
                </div>
              )}
            </>
          )}

          {tab === 'live' && (
            <div className="space-y-3">
              <div className="text-xs text-zinc-400 leading-relaxed">
                遵循标准 <span className="font-mono text-violet-300">foxglove.websocket.v1</span>{' '}
                协议，原生支持 <span className="font-mono text-emerald-300">ROS 2 CDR</span>{' '}
                二进制解码（JointState / PointCloud2 / CompressedImage）与 `/rosout` 诊断日志。
                本地一键启动推流器：<code className="px-1.5 py-0.5 rounded bg-surface-950 text-violet-300">make sim-robot</code>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={wsInput}
                  onChange={(e) => setWsInput(e.target.value)}
                  placeholder="ws://127.0.0.1:8765"
                  className="flex-1 rounded bg-surface-950 border border-surface-700 px-3 py-1.5 text-xs font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
                />
                <button
                  type="button"
                  onClick={() => {
                    connectFoxgloveWs(wsInput);
                    setShow(false);
                  }}
                  className="px-3.5 py-1.5 rounded bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <Wifi className="w-3.5 h-3.5" /> 连接真机
                </button>
              </div>

              <div className="flex items-center justify-between gap-2 p-2.5 rounded bg-surface-850 border border-surface-700 text-xs">
                <div>
                  <div className="text-zinc-200 font-medium">模拟 30Hz 真机遥操作推流</div>
                  <div className="text-[10.5px] text-zinc-400 mt-0.5">
                    无物理机器人时验证实时 3D 机械臂响应、Topic 流与 `/rosout` 心跳日志
                  </div>
                </div>
                {liveState === 'connected' || liveState === 'simulated' ? (
                  <button
                    type="button"
                    onClick={disconnectLive}
                    className="px-3 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium inline-flex items-center gap-1 shrink-0"
                  >
                    <WifiOff className="w-3.5 h-3.5" /> 断开实时流
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={startSimulatedLive}
                    className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium shrink-0"
                  >
                    启动模拟推流
                  </button>
                )}
              </div>

              {liveInfo && (
                <div className="text-[11px] font-mono text-zinc-300 bg-surface-950 border border-surface-700 rounded px-2.5 py-1.5">
                  状态：{liveState} · {liveInfo}
                </div>
              )}
            </div>
          )}

          {tab === 'cloud' && (
            <div className="space-y-3 text-xs text-zinc-300">
              <p className="text-zinc-400 leading-relaxed">
                连接到 EpiScope 云端数据中台（PostgreSQL + MinIO HTTP 206 Range），获取团队共享的
                Episode 轨迹池、质检审批状态机与 EpiCopilot 智能体服务。
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    disconnectLive();
                    setShow(false);
                    setShowLoginModal(true);
                  }}
                  className="px-3.5 py-1.5 rounded bg-violet-600 hover:bg-violet-500 text-white font-medium"
                >
                  管理云端账号与 RBAC 角色
                </button>
                <button
                  type="button"
                  onClick={() => {
                    disconnectLive();
                    setShow(false);
                    void refreshCatalog();
                  }}
                  className="px-3.5 py-1.5 rounded bg-surface-800 hover:bg-surface-700 border border-surface-600 text-zinc-200"
                >
                  重新同步云端列表
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
