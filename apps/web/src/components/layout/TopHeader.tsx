import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Box,
  Building2,
  ChevronDown,
  ChevronRight,
  Circle,
  CloudUpload,
  Download,
  FolderOpen,
  LayoutGrid,
  Moon,
  Package,
  Play,
  Plus,
  Radio,
  Save,
  Search,
  Server,
  Square,
  Sun,
  Trash2,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import {
  PANEL_CATALOG,
  workspaceController,
  type LayoutPresetId,
  type SavedLayoutRecord,
} from '@/components/layout/DockWorkspace';
import { useAuthStore } from '@/store/useAuthStore';
import { useCopilotStore } from '@/store/useCopilotStore';
import { useEpisodeStore } from '@/store/useEpisodeStore';
import { usePerfStore } from '@/store/usePerfStore';
import { useStudioStore } from '@/store/useStudioStore';
import { useThemeStore } from '@/store/useThemeStore';

const ROLE_BADGE: Record<string, { label: string; cls: string }> = {
  admin: { label: '管理员', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/35' },
  reviewer: { label: '质检员', cls: 'bg-violet-500/15 text-violet-300 border-violet-500/35' },
  algorithm: { label: '算法', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/35' },
};

const LAYOUT_PRESETS: Array<{ id: LayoutPresetId; label: string; desc: string }> = [
  { id: 'qa_default', label: '具身质检默认布局', desc: '数据集 + 3D + 曲线 + 相机/质检/Copilot' },
  { id: 'algo_debug', label: '算法深度调试布局', desc: 'Topic 树 + 3D + 表达式曲线 + Raw Messages' },
  { id: 'telemetry_overview', label: '全域遥测监控布局', desc: 'Topic + 日志 + 3D + 相机 + 曲线 + Raw' },
];

interface TopHeaderProps {
  onOpenUploadModal?: () => void;
  onOpenDatasetsModal?: () => void;
  onOpenEnterpriseModal?: () => void;
  onOpenVisualSearchModal?: () => void;
  onOpenQaAnalyticsModal?: () => void;
  onOpenLanding?: () => void;
}

export function TopHeader({
  onOpenUploadModal,
  onOpenDatasetsModal,
  onOpenEnterpriseModal,
  onOpenVisualSearchModal,
  onOpenQaAnalyticsModal,
  onOpenLanding,
}: TopHeaderProps) {
  const activeMeta = useEpisodeStore((s) => s.activeMeta);
  const fps = usePerfStore((s) => s.fps);
  const maxVideoDriftMs = usePerfStore((s) => s.maxVideoDriftMs);
  const showPerfHud = usePerfStore((s) => s.showPerfHud);
  const togglePerfHud = usePerfStore((s) => s.togglePerfHud);

  const mode = useAuthStore((s) => s.mode);
  const user = useAuthStore((s) => s.user);
  const quota = useAuthStore((s) => s.quota);
  const setShowLoginModal = useAuthStore((s) => s.setShowLoginModal);
  const setShowObservabilityModal = useCopilotStore((s) => s.setShowObservabilityModal);

  const dataSourceOrigin = useStudioStore((s) => s.dataSourceOrigin);
  const sourceLabel = useStudioStore((s) => s.sourceLabel);
  const liveState = useStudioStore((s) => s.liveState);
  const recordingStats = useStudioStore((s) => s.recordingStats);
  const lastRecordedMcap = useStudioStore((s) => s.lastRecordedMcap);
  const ingestingRecordedMcap = useStudioStore((s) => s.ingestingRecordedMcap);
  const recordedIngestMessage = useStudioStore((s) => s.recordedIngestMessage);
  const startLiveRecording = useStudioStore((s) => s.startLiveRecording);
  const stopLiveRecording = useStudioStore((s) => s.stopLiveRecording);
  const clearRecordedMcap = useStudioStore((s) => s.clearRecordedMcap);
  const downloadRecordedMcap = useStudioStore((s) => s.downloadRecordedMcap);
  const replayRecordedMcap = useStudioStore((s) => s.replayRecordedMcap);
  const uploadRecordedMcapToCloud = useStudioStore((s) => s.uploadRecordedMcapToCloud);
  const setShowOpenSourceModal = useStudioStore((s) => s.setShowOpenSourceModal);
  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);

  const [openMenu, setOpenMenu] = useState<'none' | 'panels' | 'layouts'>('none');
  const [savedLayouts, setSavedLayouts] = useState<SavedLayoutRecord[]>([]);
  const [newLayoutName, setNewLayoutName] = useState('');
  const menuRef = useRef<HTMLDivElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpenMenu('none');
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const roleBadge = user ? ROLE_BADGE[user.role] : null;
  const isLive = liveState === 'connected' || liveState === 'simulated';

  const handleExportLayout = () => {
    const json = workspaceController.exportLayoutJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `episcope_layout_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setOpenMenu('none');
  };

  return (
    <header className="h-[44px] shrink-0 bg-surface-900 border-b border-surface-700 px-3 flex items-center justify-between gap-2 relative z-[160]">
      {/* Left Brand + Foxglove Studio Command Menus */}
      <div className="flex items-center gap-1.5 min-w-0" ref={menuRef}>
        <button
          type="button"
          onClick={() => onOpenLanding?.()}
          title="查看 EpiScope 2.0 产品官网与商业定价页"
          className="flex items-center gap-1.5 hover:opacity-90 transition-opacity shrink-0"
        >
          <div className="w-6 h-6 rounded bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center shrink-0 shadow-sm shadow-violet-950/60">
            <Box className="w-3.5 h-3.5 text-white" />
          </div>
          <span className="font-semibold tracking-tight text-xs text-zinc-100">EpiScope</span>
          <span className="text-[10px] font-mono px-1 py-0 rounded bg-violet-500/15 text-violet-300 border border-violet-500/30">
            2.0
          </span>
        </button>

        {/* Open Data Source Button */}
        <button
          type="button"
          onClick={() => {
            setOpenMenu('none');
            setShowOpenSourceModal(true);
          }}
          className="ml-1 inline-flex items-center gap-1 px-2 py-1 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-[11px] text-zinc-200 transition-colors shrink-0"
          title="打开本地 MCAP/Parquet/URDF、连接 Foxglove WebSocket 真机流或云端数据"
        >
          <FolderOpen className="w-3 h-3 text-violet-400" />
          <span>打开数据源</span>
        </button>

        {/* M2: Multipart Cloud Upload & Dataset Versions */}
        <button
          type="button"
          onClick={() => {
            setOpenMenu('none');
            onOpenUploadModal?.();
          }}
          className="hidden lg:inline-flex items-center gap-1 px-2 py-1 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-[11px] text-zinc-200 transition-colors shrink-0"
          title="分片断点续传并触发异步入湖管线"
        >
          <CloudUpload className="w-3 h-3 text-sky-400" />
          <span>上传入湖</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setOpenMenu('none');
            onOpenDatasetsModal?.();
          }}
          className="hidden lg:inline-flex items-center gap-1 px-2 py-1 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-[11px] text-zinc-200 transition-colors shrink-0"
          title="管理不可变训练数据集版本、Diff 对比与 Python SDK"
        >
          <Package className="w-3 h-3 text-emerald-400" />
          <span>数据集版本</span>
        </button>

        {/* M3: Enterprise SaaS & Billing Console */}
        <button
          type="button"
          onClick={() => {
            setOpenMenu('none');
            onOpenEnterpriseModal?.();
          }}
          className="hidden lg:inline-flex items-center gap-1 px-2 py-1 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-[11px] text-zinc-200 transition-colors shrink-0"
          title="企业多租户、机队资产、API Keys、BYOC 云存储、用量计费与离线 License"
        >
          <Building2 className="w-3 h-3 text-amber-400" />
          <span>企业中心</span>
        </button>

        {/* M4: AI Visual Search & VLM QA */}
        <button
          type="button"
          onClick={() => {
            setOpenMenu('none');
            onOpenVisualSearchModal?.();
          }}
          className="hidden md:inline-flex items-center gap-1 px-2 py-1 rounded bg-fuchsia-500/12 hover:bg-fuchsia-500/20 border border-fuchsia-500/35 text-[11px] text-fuchsia-200 transition-colors shrink-0"
          title="自然语言以文搜帧与 VLM 关键帧视觉语义质检"
        >
          <Search className="w-3 h-3 text-fuchsia-400" />
          <span>AI 搜帧</span>
        </button>

        {/* v2.1: QA Operational Analytics Dashboard */}
        <button
          type="button"
          onClick={() => {
            setOpenMenu('none');
            onOpenQaAnalyticsModal?.();
          }}
          className="hidden xl:inline-flex items-center gap-1 px-2 py-1 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-[11px] text-zinc-200 transition-colors shrink-0"
          title="打开组织级质检良品率、高频异常分布与数据集 RMSE 统计看板"
        >
          <BarChart3 className="w-3 h-3 text-emerald-400" />
          <span>质检看板</span>
        </button>

        {/* + Add Panel Dropdown */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setOpenMenu(openMenu === 'panels' ? 'none' : 'panels')}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] transition-colors shrink-0 ${
              openMenu === 'panels'
                ? 'bg-violet-500/20 border-violet-500/50 text-violet-100'
                : 'bg-surface-850 hover:bg-surface-800 border-surface-700 text-zinc-200'
            }`}
          >
            <Plus className="w-3 h-3 text-violet-400" />
            <span>添加面板</span>
          </button>

          {openMenu === 'panels' && (
            <div className="absolute left-0 top-full mt-1 w-64 rounded-md bg-surface-900 border border-surface-600 shadow-2xl shadow-black/80 py-1 z-[190]">
              <div className="px-2.5 py-1 text-[10px] font-medium text-zinc-500 border-b border-surface-700/70">
                动态添加 Studio 面板到当前工作台
              </div>
              {PANEL_CATALOG.map((p) => (
                <button
                  key={p.type}
                  type="button"
                  onClick={() => {
                    workspaceController.addPanel(p.type);
                    setOpenMenu('none');
                  }}
                  className="w-full text-left px-2.5 py-1.5 hover:bg-surface-800 transition-colors"
                >
                  <div className="text-[11.5px] text-zinc-100 font-medium">{p.title}</div>
                  <div className="text-[10px] text-zinc-500">{p.desc}</div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Layout Manager Dropdown */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              const next = openMenu === 'layouts' ? 'none' : 'layouts';
              if (next === 'layouts') {
                setSavedLayouts(workspaceController.listSavedLayouts());
              }
              setOpenMenu(next);
            }}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] transition-colors shrink-0 ${
              openMenu === 'layouts'
                ? 'bg-violet-500/20 border-violet-500/50 text-violet-100'
                : 'bg-surface-850 hover:bg-surface-800 border-surface-700 text-zinc-200'
            }`}
          >
            <LayoutGrid className="w-3 h-3 text-violet-400" />
            <span>布局</span>
            <ChevronDown className="w-3 h-3 text-zinc-500" />
          </button>

          {openMenu === 'layouts' && (
            <div className="absolute left-0 top-full mt-1 w-72 rounded-md bg-surface-900 border border-surface-600 shadow-2xl shadow-black/80 p-2 space-y-2 z-[190]">
              <div>
                <div className="text-[10px] font-medium text-zinc-500 mb-1">预设工作台布局</div>
                <div className="space-y-1">
                  {LAYOUT_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        workspaceController.applyPreset(preset.id);
                        setOpenMenu('none');
                      }}
                      className="w-full text-left px-2 py-1.5 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700/80 transition-colors"
                    >
                      <div className="text-[11px] font-medium text-zinc-100">{preset.label}</div>
                      <div className="text-[9.5px] text-zinc-500">{preset.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Save current layout */}
              <div className="pt-1.5 border-t border-surface-700 space-y-1.5">
                <div className="text-[10px] font-medium text-zinc-500">保存当前自定义布局</div>
                <div className="flex gap-1">
                  <input
                    type="text"
                    value={newLayoutName}
                    onChange={(e) => setNewLayoutName(e.target.value)}
                    placeholder="输入布局名称..."
                    className="flex-1 rounded bg-surface-950 border border-surface-700 px-2 py-1 text-[11px] text-zinc-100 focus:outline-none focus:border-violet-500"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setSavedLayouts(workspaceController.saveNamedLayout(newLayoutName));
                      setNewLayoutName('');
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-violet-600 hover:bg-violet-500 text-white text-[10.5px]"
                  >
                    <Save className="w-3 h-3" /> 保存
                  </button>
                </div>

                {savedLayouts.length > 0 && (
                  <div className="space-y-1 max-h-28 overflow-y-auto">
                    {savedLayouts.map((sl) => (
                      <div
                        key={sl.id}
                        className="flex items-center justify-between gap-1 px-2 py-1 rounded bg-surface-850 border border-surface-700 text-[11px]"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            workspaceController.loadSavedLayout(sl.id);
                            setOpenMenu('none');
                          }}
                          className="truncate text-left text-zinc-200 hover:text-violet-300 flex-1"
                        >
                          {sl.name}
                        </button>
                        <button
                          type="button"
                          onClick={() => setSavedLayouts(workspaceController.deleteSavedLayout(sl.id))}
                          className="text-zinc-500 hover:text-rose-400 p-0.5"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Export / Import JSON */}
              <div className="pt-1.5 border-t border-surface-700 flex items-center gap-1.5 text-[10.5px]">
                <button
                  type="button"
                  onClick={handleExportLayout}
                  className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-zinc-300"
                >
                  <Download className="w-3 h-3" /> 导出 JSON
                </button>
                <button
                  type="button"
                  onClick={() => importInputRef.current?.click()}
                  className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-zinc-300"
                >
                  <Upload className="w-3 h-3" /> 导入 JSON
                </button>
                <input
                  ref={importInputRef}
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    void f.text().then((txt) => {
                      workspaceController.importLayoutJson(txt);
                      setOpenMenu('none');
                    });
                  }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Active Recording Breadcrumb */}
        {activeMeta && (
          <div className="hidden 2xl:flex items-center gap-1 text-[11px] text-zinc-400 truncate ml-1 pl-2 border-l border-surface-700">
            <span className="font-mono text-zinc-200">{activeMeta.episodeCode}</span>
            <ChevronRight className="w-3 h-3 text-zinc-600 shrink-0" />
            <span className="truncate max-w-[200px]">{activeMeta.taskName}</span>
          </div>
        )}
      </div>

        {/* Right Precision Telemetry & Platform Controls */}
      <div className="flex items-center gap-1.5 text-[11px] shrink-0">
        <button
          type="button"
          onClick={toggleTheme}
          className="flex items-center gap-1 px-2 py-1 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-zinc-200 transition-colors"
          title={theme === 'dark' ? '切换至亮色模式' : '切换至暗色模式'}
        >
          {theme === 'dark' ? (
            <Sun className="w-3.5 h-3.5 text-amber-400" />
          ) : (
            <Moon className="w-3.5 h-3.5 text-violet-500" />
          )}
          <span className="hidden sm:inline">{theme === 'dark' ? '亮色' : '暗色'}</span>
        </button>

        <button
          type="button"
          onClick={() => setShowObservabilityModal(true)}
          className="flex items-center gap-1 px-2 py-0.5 rounded bg-violet-500/12 hover:bg-violet-500/20 text-violet-300 border border-violet-500/35 text-[10.5px] transition-colors"
          title="查看 EpiCopilot Trace、延迟、Token 与人工反馈监控"
        >
          <Activity className="w-3 h-3" />
          <span>Agent 监控</span>
        </button>

        {/* Live Stream MCAP Recorder Pill (visible whenever connected to live WS / simulator) */}
        {isLive &&
          (recordingStats.active ? (
            <button
              type="button"
              onClick={() => void stopLiveRecording()}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white border border-rose-400/50 font-mono text-[10.5px] tabular-nums transition-colors"
              title="点击停止录制并封装为标准 ROS 2 .mcap 文件"
            >
              <Square className="w-2.5 h-2.5 fill-current animate-pulse" />
              <span>
                REC {recordingStats.elapsedSec.toFixed(1)}s · {recordingStats.jointFrameCount}帧
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={startLiveRecording}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/40 text-[10.5px] transition-colors"
              title="无损录制当前实时流为标准 ROS 2 .mcap（支持导出或一键入湖）"
            >
              <Circle className="w-2.5 h-2.5 fill-rose-500 text-rose-500" />
              <span>录制 MCAP</span>
            </button>
          ))}

        {/* Data Source Status Pill */}
        <button
          type="button"
          onClick={() => setShowOpenSourceModal(true)}
          className={`flex items-center gap-1 px-2 py-0.5 rounded border text-[10.5px] transition-colors max-w-[175px] truncate ${
            isLive
              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
              : dataSourceOrigin === 'local_mcap' || dataSourceOrigin === 'local_parquet'
                ? 'bg-fuchsia-500/15 text-fuchsia-200 border-fuchsia-500/35'
                : mode === 'api'
                  ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                  : 'bg-surface-850 text-zinc-400 border-surface-700'
          }`}
        >
          {isLive ? <Radio className="w-3 h-3 animate-pulse shrink-0" /> : <Server className="w-3 h-3 shrink-0" />}
          <span className="truncate">
            {isLive
              ? 'LIVE 实时流'
              : dataSourceOrigin === 'local_mcap' || dataSourceOrigin === 'local_parquet'
                ? sourceLabel
                : mode === 'api'
                  ? '在线 API · Range 206'
                  : '离线演示模式'}
          </span>
        </button>

        {/* Live Tenant AI Quota Pill */}
        {mode === 'api' && quota && (
          <button
            type="button"
            onClick={() => {
              setOpenMenu('none');
              onOpenEnterpriseModal?.();
            }}
            className={`hidden xl:inline-flex items-center gap-1 px-2 py-0.5 rounded border font-mono text-[10.5px] tabular-nums transition-colors ${
              quota.ai_calls_remaining === 0
                ? 'bg-rose-500/15 text-rose-300 border-rose-500/45 hover:bg-rose-500/25'
                : quota.ai_calls_used / Math.max(quota.ai_quota_monthly, 1) >= 0.8
                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/40 hover:bg-amber-500/25'
                  : 'bg-surface-850 text-zinc-300 border-surface-700 hover:bg-surface-800'
            }`}
            title={`组织「${quota.org_name}」(${quota.plan_tier}) 本月 AI 额度 · 点击管理套餐升级`}
          >
            <span>
              AI {quota.ai_calls_used}/{quota.ai_quota_monthly}
            </span>
          </button>
        )}

        {/* RBAC Role Switcher */}
        <button
          type="button"
          onClick={() => setShowLoginModal(true)}
          className="hidden md:flex items-center gap-1 px-2 py-0.5 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-zinc-200 transition-colors"
          title="点击切换 RBAC 角色账号"
        >
          <UserCheck className="w-3.5 h-3.5 text-violet-400" />
          <span>{user ? user.username : '切换角色'}</span>
          {roleBadge && (
            <span className={`text-[9.5px] px-1 py-0 rounded border ${roleBadge.cls}`}>
              {roleBadge.label}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={togglePerfHud}
          title="点击展开/收起实时性能监控浮窗 (PerfHUD)"
          className={`flex items-center divide-x divide-surface-700 rounded border overflow-hidden font-mono text-[10.5px] tabular-nums transition-colors ${
            showPerfHud
              ? 'bg-violet-500/15 border-violet-500/50'
              : 'bg-surface-850 border-surface-700 hover:border-surface-600'
          }`}
        >
          <div className="flex items-center gap-1 px-2 py-0.5">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                fps >= 55 ? 'bg-emerald-400' : 'bg-amber-400'
              }`}
            />
            <span className="text-zinc-100 font-medium">{fps} FPS</span>
          </div>
          <div className="flex items-center gap-1 px-2 py-0.5">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                maxVideoDriftMs < 16 ? 'bg-violet-400' : 'bg-rose-400'
              }`}
            />
            <span className="text-zinc-100 font-medium">{maxVideoDriftMs.toFixed(1)}ms</span>
          </div>
        </button>
      </div>

      {/* Floating Post-Recording Action Bar (Download / Replay / Cloud Ingest) */}
      {lastRecordedMcap && (
        <div className="fixed top-12 right-3 z-[210] w-[420px] max-w-[92vw] rounded-lg bg-surface-900 border border-violet-500/50 shadow-2xl p-3 text-xs text-zinc-200 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="font-semibold text-zinc-100 flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5 text-emerald-400" />
                实时录包已封装完成（ROS 2 MCAP）
              </div>
              <div className="text-[11px] font-mono text-zinc-400 mt-0.5">
                {lastRecordedMcap.filename} · {lastRecordedMcap.durationSec}s ·{' '}
                {lastRecordedMcap.jointFrameCount} 关节帧 ·{' '}
                {(lastRecordedMcap.bytes.byteLength / 1024).toFixed(1)} KB
              </div>
            </div>
            <button
              type="button"
              onClick={clearRecordedMcap}
              className="p-0.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-surface-800"
              title="关闭"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {recordedIngestMessage && (
            <div className="text-[11px] font-mono px-2 py-1 rounded bg-surface-950 border border-surface-700 text-zinc-300">
              {recordedIngestMessage}
            </div>
          )}

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={downloadRecordedMcap}
              className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-zinc-200"
            >
              <Download className="w-3.5 h-3.5 text-sky-400" /> 下载 .mcap
            </button>
            <button
              type="button"
              onClick={() => void replayRecordedMcap()}
              className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-zinc-200"
            >
              <Play className="w-3.5 h-3.5 text-emerald-400" /> 立即回放
            </button>
            <button
              type="button"
              disabled={ingestingRecordedMcap}
              onClick={() => void uploadRecordedMcapToCloud()}
              className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-white font-medium"
            >
              <CloudUpload className="w-3.5 h-3.5" />
              {ingestingRecordedMcap ? '入湖中...' : '一键入湖云端'}
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
