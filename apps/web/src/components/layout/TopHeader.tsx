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
  SlidersHorizontal,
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
  { id: 'qa_default', label: '标准质检视图（推荐）', desc: '数据集 + 3D + 曲线 + 相机/质检/AI' },
  { id: 'algo_debug', label: '算法调试视图', desc: 'Topic 树 + 3D + 表达式曲线 + 原始帧' },
  { id: 'telemetry_overview', label: '全域遥测视图', desc: 'Topic + 日志 + 3D + 相机 + 曲线' },
];

const UI_MODE_STORAGE_KEY = 'episcope_ui_density_mode';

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

  const [proMode, setProMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return localStorage.getItem(UI_MODE_STORAGE_KEY) === 'pro';
  });
  const [openMenu, setOpenMenu] = useState<'none' | 'tools' | 'view'>('none');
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

  const toggleProMode = () => {
    const next = !proMode;
    setProMode(next);
    if (typeof window !== 'undefined') {
      localStorage.setItem(UI_MODE_STORAGE_KEY, next ? 'pro' : 'simple');
    }
    setOpenMenu('none');
  };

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
    <header className="h-[46px] shrink-0 bg-surface-900 border-b border-surface-700 px-3.5 flex items-center justify-between gap-3 relative z-[160]">
      {/* Left: Brand + Clean Core Actions */}
      <div className="flex items-center gap-2 min-w-0" ref={menuRef}>
        <button
          type="button"
          onClick={() => onOpenLanding?.()}
          title="查看 EpiScope 产品首页与定价"
          className="flex items-center gap-2 hover:opacity-90 transition-opacity shrink-0 mr-1"
        >
          <div className="w-6 h-6 rounded-md bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center shrink-0 shadow-sm shadow-violet-950/60">
            <Box className="w-3.5 h-3.5 text-white" />
          </div>
          <span className="font-semibold tracking-tight text-sm text-zinc-100">EpiScope</span>
        </button>

        {/* Primary Action: Open Local / Live / Cloud Source */}
        <button
          type="button"
          onClick={() => {
            setOpenMenu('none');
            setShowOpenSourceModal(true);
          }}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium transition-colors shrink-0"
          title="打开本地 MCAP/Parquet/URDF 或连接真机 WebSocket"
        >
          <FolderOpen className="w-3.5 h-3.5" />
          <span>打开数据源</span>
        </button>

        {/* Clean Tools Dropdown (consolidates Upload, Versions, Analytics, AI Search, Enterprise) */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setOpenMenu(openMenu === 'tools' ? 'none' : 'tools')}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-xs transition-colors shrink-0 ${
              openMenu === 'tools'
                ? 'bg-violet-500/20 border-violet-500/50 text-violet-100'
                : 'bg-surface-850 hover:bg-surface-800 border-surface-700 text-zinc-200'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-400" />
            <span>工作台工具</span>
            <ChevronDown className="w-3 h-3 text-zinc-400" />
          </button>

          {openMenu === 'tools' && (
            <div className="absolute left-0 top-full mt-1.5 w-64 rounded-lg bg-surface-900 border border-surface-600 shadow-2xl shadow-black/75 py-1.5 z-[190] text-xs">
              <div className="px-3 py-1 text-[10.5px] font-medium text-zinc-500">
                数据与质检
              </div>
              <button
                type="button"
                onClick={() => {
                  setOpenMenu('none');
                  onOpenUploadModal?.();
                }}
                className="w-full text-left px-3 py-2 hover:bg-surface-800 flex items-center gap-2.5 text-zinc-200"
              >
                <CloudUpload className="w-4 h-4 text-sky-400 shrink-0" />
                <div>
                  <div className="font-medium">上传入湖</div>
                  <div className="text-[10.5px] text-zinc-400">上传 .parquet / .mcap / .mp4</div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpenMenu('none');
                  onOpenVisualSearchModal?.();
                }}
                className="w-full text-left px-3 py-2 hover:bg-surface-800 flex items-center gap-2.5 text-zinc-200"
              >
                <Search className="w-4 h-4 text-fuchsia-400 shrink-0" />
                <div>
                  <div className="font-medium">AI 搜帧与 VLM 质检</div>
                  <div className="text-[10.5px] text-zinc-400">自然语言搜索关键帧片段</div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpenMenu('none');
                  onOpenQaAnalyticsModal?.();
                }}
                className="w-full text-left px-3 py-2 hover:bg-surface-800 flex items-center gap-2.5 text-zinc-200"
              >
                <BarChart3 className="w-4 h-4 text-emerald-400 shrink-0" />
                <div>
                  <div className="font-medium">质检看板</div>
                  <div className="text-[10.5px] text-zinc-400">良品率、异常分布与 RMSE 统计</div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpenMenu('none');
                  onOpenDatasetsModal?.();
                }}
                className="w-full text-left px-3 py-2 hover:bg-surface-800 flex items-center gap-2.5 text-zinc-200"
              >
                <Package className="w-4 h-4 text-emerald-400 shrink-0" />
                <div>
                  <div className="font-medium">数据集版本</div>
                  <div className="text-[10.5px] text-zinc-400">冻结不可变版本与 Python SDK</div>
                </div>
              </button>

              <div className="my-1 border-t border-surface-700/80" />
              <div className="px-3 py-1 text-[10.5px] font-medium text-zinc-500">
                租户与系统
              </div>
              <button
                type="button"
                onClick={() => {
                  setOpenMenu('none');
                  onOpenEnterpriseModal?.();
                }}
                className="w-full text-left px-3 py-2 hover:bg-surface-800 flex items-center gap-2.5 text-zinc-200"
              >
                <Building2 className="w-4 h-4 text-amber-400 shrink-0" />
                <div>
                  <div className="font-medium">企业中心</div>
                  <div className="text-[10.5px] text-zinc-400">成员、API Key、套餐计费与 BYOC</div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpenMenu('none');
                  setShowObservabilityModal(true);
                }}
                className="w-full text-left px-3 py-2 hover:bg-surface-800 flex items-center gap-2.5 text-zinc-200"
              >
                <Activity className="w-4 h-4 text-violet-400 shrink-0" />
                <div>
                  <div className="font-medium">Agent 监控</div>
                  <div className="text-[10.5px] text-zinc-400">EpiCopilot 调用链与延迟 Trace</div>
                </div>
              </button>

              <div className="my-1 border-t border-surface-700/80" />
              <button
                type="button"
                onClick={toggleProMode}
                className="w-full text-left px-3 py-1.5 hover:bg-surface-800 flex items-center justify-between text-[11px] text-zinc-300"
              >
                <span>界面密度：{proMode ? '专业模式（全按钮）' : '简洁模式（推荐）'}</span>
                <span className="text-violet-400 font-medium">切换</span>
              </button>
            </div>
          )}
        </div>

        {/* Clean View / Layout Dropdown */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              if (openMenu !== 'view') {
                setSavedLayouts(workspaceController.listSavedLayouts());
                setOpenMenu('view');
              } else {
                setOpenMenu('none');
              }
            }}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-xs transition-colors shrink-0 ${
              openMenu === 'view'
                ? 'bg-violet-500/20 border-violet-500/50 text-violet-100'
                : 'bg-surface-850 hover:bg-surface-800 border-surface-700 text-zinc-200'
            }`}
          >
            <LayoutGrid className="w-3.5 h-3.5 text-zinc-400" />
            <span>视图</span>
            <ChevronDown className="w-3 h-3 text-zinc-400" />
          </button>

          {openMenu === 'view' && (
            <div className="absolute left-0 top-full mt-1.5 w-72 rounded-lg bg-surface-900 border border-surface-600 shadow-2xl shadow-black/75 p-2.5 z-[190] space-y-2.5 text-xs">
              <div>
                <div className="text-[10.5px] font-medium text-zinc-500 mb-1">切换预设视图</div>
                <div className="space-y-1">
                  {LAYOUT_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        workspaceController.applyPreset(preset.id);
                        setOpenMenu('none');
                      }}
                      className="w-full text-left px-2 py-1.5 rounded hover:bg-surface-800 transition-colors"
                    >
                      <div className="text-zinc-200 font-medium">{preset.label}</div>
                      <div className="text-[10.5px] text-zinc-400">{preset.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="border-t border-surface-700/80 pt-2">
                <div className="text-[10.5px] font-medium text-zinc-500 mb-1 flex items-center gap-1">
                  <Plus className="w-3 h-3 text-violet-400" /> 添加功能面板
                </div>
                <div className="grid grid-cols-2 gap-1">
                  {PANEL_CATALOG.map((p) => (
                    <button
                      key={p.type}
                      type="button"
                      onClick={() => {
                        workspaceController.addPanel(p.type);
                        setOpenMenu('none');
                      }}
                      className="text-left px-2 py-1 rounded bg-surface-950/60 hover:bg-surface-800 border border-surface-700/70 text-[11px] text-zinc-200 truncate"
                    >
                      + {p.title}
                    </button>
                  ))}
                </div>
              </div>

              <div className="border-t border-surface-700/80 pt-2 space-y-1.5">
                <div className="flex gap-1">
                  <input
                    type="text"
                    value={newLayoutName}
                    onChange={(e) => setNewLayoutName(e.target.value)}
                    placeholder="保存当前布局名称..."
                    className="flex-1 rounded bg-surface-950 border border-surface-700 px-2 py-1 text-[11px] text-zinc-100 focus:outline-none focus:border-violet-500"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const next = workspaceController.saveNamedLayout(newLayoutName);
                      setSavedLayouts(next);
                      setNewLayoutName('');
                    }}
                    className="px-2 py-1 rounded bg-violet-600 hover:bg-violet-500 text-white text-[11px] inline-flex items-center gap-1"
                  >
                    <Save className="w-3 h-3" /> 保存
                  </button>
                </div>

                {savedLayouts.length > 0 && (
                  <div className="space-y-1 max-h-24 overflow-y-auto">
                    {savedLayouts.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-1 px-2 py-1 rounded bg-surface-950/70 border border-surface-800"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            workspaceController.loadSavedLayout(item.id);
                            setOpenMenu('none');
                          }}
                          className="text-left truncate flex-1 text-[11px] text-zinc-200 hover:text-violet-300"
                        >
                          {item.name}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            workspaceController.deleteSavedLayout(item.id);
                            setSavedLayouts(workspaceController.listSavedLayouts());
                          }}
                          className="text-zinc-500 hover:text-rose-400"
                          title="删除"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex items-center gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      togglePerfHud();
                      setOpenMenu('none');
                    }}
                    className="flex-1 px-2 py-1 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-[11px] text-zinc-300"
                  >
                    {showPerfHud ? '隐藏性能浮窗' : '显示性能浮窗'}
                  </button>
                  <button
                    type="button"
                    onClick={handleExportLayout}
                    className="px-2 py-1 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-[11px] text-zinc-300 inline-flex items-center gap-1"
                    title="导出布局 JSON"
                  >
                    <Download className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => importInputRef.current?.click()}
                    className="px-2 py-1 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-[11px] text-zinc-300 inline-flex items-center gap-1"
                    title="导入布局 JSON"
                  >
                    <Upload className="w-3 h-3" />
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
            </div>
          )}
        </div>

        {/* Optional Pro Mode quick shortcuts */}
        {proMode && (
          <div className="hidden xl:flex items-center gap-1.5 pl-1 border-l border-surface-700/80">
            <button
              type="button"
              onClick={() => onOpenVisualSearchModal?.()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-fuchsia-500/12 hover:bg-fuchsia-500/20 border border-fuchsia-500/35 text-[11px] text-fuchsia-200"
            >
              <Search className="w-3 h-3 text-fuchsia-400" /> AI 搜帧
            </button>
            <button
              type="button"
              onClick={() => onOpenQaAnalyticsModal?.()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-[11px] text-zinc-200"
            >
              <BarChart3 className="w-3 h-3 text-emerald-400" /> 质检看板
            </button>
            <button
              type="button"
              onClick={() => onOpenEnterpriseModal?.()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-[11px] text-zinc-200"
            >
              <Building2 className="w-3 h-3 text-amber-400" /> 企业中心
            </button>
          </div>
        )}

        {/* Active Episode Breadcrumb (desktop wide only) */}
        {activeMeta && (
          <div className="hidden 2xl:flex items-center gap-1.5 text-xs text-zinc-400 pl-2 border-l border-surface-700/70 min-w-0">
            <span className="truncate max-w-[160px] text-zinc-400">{activeMeta.datasetName}</span>
            <ChevronRight className="w-3 h-3 shrink-0 text-zinc-600" />
            <span className="font-mono text-zinc-200 shrink-0">{activeMeta.episodeCode}</span>
          </div>
        )}
      </div>

      {/* Right: Minimal Status + Theme + Account */}
      <div className="flex items-center gap-2 text-xs shrink-0">
        {/* Live Stream MCAP Recorder Pill (only shown when connected to live stream) */}
        {isLive &&
          (recordingStats.active ? (
            <button
              type="button"
              onClick={() => void stopLiveRecording()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-500 text-white border border-rose-400/50 font-mono text-[11px] tabular-nums transition-colors"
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
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/40 text-[11px] transition-colors"
              title="无损录制当前实时流为标准 ROS 2 .mcap"
            >
              <Circle className="w-2.5 h-2.5 fill-rose-500 text-rose-500" />
              <span>录制 MCAP</span>
            </button>
          ))}

        {/* Compact Data Source Status Pill */}
        <button
          type="button"
          onClick={() => setShowOpenSourceModal(true)}
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] transition-colors max-w-[185px] truncate ${
            isLive
              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
              : dataSourceOrigin === 'local_mcap' || dataSourceOrigin === 'local_parquet'
                ? 'bg-fuchsia-500/15 text-fuchsia-200 border-fuchsia-500/35'
                : mode === 'api'
                  ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                  : 'bg-surface-850 text-zinc-400 border-surface-700'
          }`}
        >
          {isLive ? (
            <Radio className="w-3 h-3 animate-pulse shrink-0" />
          ) : (
            <Server className="w-3 h-3 shrink-0" />
          )}
          <span className="truncate">
            {isLive
              ? 'LIVE 实时流'
              : dataSourceOrigin === 'local_mcap' || dataSourceOrigin === 'local_parquet'
                ? sourceLabel
                : mode === 'api'
                  ? '在线云端'
                  : '离线模式'}
          </span>
        </button>

        {/* Live AI Quota Pill */}
        {mode === 'api' && quota && (
          <button
            type="button"
            onClick={() => {
              setOpenMenu('none');
              onOpenEnterpriseModal?.();
            }}
            className={`hidden md:inline-flex items-center gap-1 px-2 py-1 rounded-md border font-mono text-[11px] tabular-nums transition-colors ${
              quota.ai_calls_remaining === 0
                ? 'bg-rose-500/15 text-rose-300 border-rose-500/45 hover:bg-rose-500/25'
                : quota.ai_calls_used / Math.max(quota.ai_quota_monthly, 1) >= 0.8
                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/40 hover:bg-amber-500/25'
                  : 'bg-surface-850 text-zinc-300 border-surface-700 hover:bg-surface-800'
            }`}
            title={`组织「${quota.org_name}」(${quota.plan_tier}) 本月 AI 额度 · 点击管理套餐`}
          >
            <span>
              AI {quota.ai_calls_used}/{quota.ai_quota_monthly}
            </span>
          </button>
        )}

        {/* Theme Switcher */}
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? '亮色' : '暗色'}
          className="flex items-center gap-1 px-2 py-1 rounded-md bg-surface-850 hover:bg-surface-800 border border-surface-700 text-zinc-200 transition-colors"
          title={theme === 'dark' ? '切换至亮色模式' : '切换至暗色模式'}
        >
          {theme === 'dark' ? (
            <Sun className="w-3.5 h-3.5 text-amber-400" />
          ) : (
            <Moon className="w-3.5 h-3.5 text-violet-500" />
          )}
          <span className="hidden sm:inline text-[11px]">{theme === 'dark' ? '亮色' : '暗色'}</span>
        </button>

        {/* Account & Role Button */}
        <button
          type="button"
          onClick={() => setShowLoginModal(true)}
          className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-surface-850 hover:bg-surface-800 border border-surface-700 text-zinc-200 transition-colors"
          title="切换账号、注册企业或登出"
        >
          <UserCheck className="w-3.5 h-3.5 text-violet-400" />
          <span className="hidden sm:inline text-[11.5px]">{user ? user.username : '登录'}</span>
          {roleBadge && (
            <span className={`text-[10px] px-1 py-0 rounded border ${roleBadge.cls}`}>
              {roleBadge.label}
            </span>
          )}
        </button>

        {/* Perf Telemetry Chip: only shown in Pro Mode */}
        {proMode && (
          <button
            type="button"
            onClick={togglePerfHud}
            title="展开/收起性能监控浮窗 (PerfHUD)"
            className={`flex items-center divide-x divide-surface-700 rounded-md border overflow-hidden font-mono text-[10.5px] tabular-nums transition-colors ${
              showPerfHud
                ? 'bg-violet-500/15 border-violet-500/50'
                : 'bg-surface-850 hover:bg-surface-800 border-surface-700'
            }`}
          >
            <span className="px-2 py-1 text-zinc-300">
              <strong className={fps >= 55 ? 'text-emerald-400' : 'text-amber-400'}>{fps}</strong>
              <span className="text-zinc-500 ml-0.5">FPS</span>
            </span>
            <span className="px-2 py-1 text-zinc-300">
              <strong className={maxVideoDriftMs <= 16 ? 'text-emerald-400' : 'text-amber-400'}>
                {maxVideoDriftMs}ms
              </strong>
            </span>
          </button>
        )}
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
