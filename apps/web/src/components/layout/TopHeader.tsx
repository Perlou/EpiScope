import { Box, ChevronRight, Keyboard, Server, UserCheck } from 'lucide-react';
import { useAuthStore } from '@/store/useAuthStore';
import { useEpisodeStore } from '@/store/useEpisodeStore';
import { usePerfStore } from '@/store/usePerfStore';

const ROLE_BADGE: Record<string, { label: string; cls: string }> = {
  admin: { label: '管理员', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/35' },
  reviewer: { label: '质检员', cls: 'bg-violet-500/15 text-violet-300 border-violet-500/35' },
  algorithm: { label: '算法', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/35' },
};

export function TopHeader() {
  const activeMeta = useEpisodeStore((s) => s.activeMeta);
  const fps = usePerfStore((s) => s.fps);
  const maxVideoDriftMs = usePerfStore((s) => s.maxVideoDriftMs);

  const mode = useAuthStore((s) => s.mode);
  const user = useAuthStore((s) => s.user);
  const setShowLoginModal = useAuthStore((s) => s.setShowLoginModal);

  const roleBadge = user ? ROLE_BADGE[user.role] : null;

  return (
    <header className="h-[38px] shrink-0 bg-surface-900 border-b border-surface-700 px-3 flex items-center justify-between gap-3">
      {/* Left Brand + Path Breadcrumb */}
      <div className="flex items-center gap-2 min-w-0">
        <div className="w-6 h-6 rounded bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center shrink-0 shadow-sm shadow-violet-950/60">
          <Box className="w-3.5 h-3.5 text-white" />
        </div>
        <div className="flex items-center gap-1.5 min-w-0 text-xs">
          <span className="font-semibold tracking-tight text-zinc-100">EpiScope</span>
          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-300 border border-violet-500/30">
            v1.0
          </span>
          {activeMeta && (
            <div className="hidden md:flex items-center gap-1 text-[11px] text-zinc-400 truncate ml-1 pl-2 border-l border-surface-700">
              <span className="font-mono text-zinc-200">{activeMeta.episodeCode}</span>
              <ChevronRight className="w-3 h-3 text-zinc-600 shrink-0" />
              <span className="truncate">{activeMeta.taskName}</span>
              <span className="ml-1.5 font-mono text-[10px] text-zinc-500 shrink-0">
                ({activeMeta.numFrames} 帧 · {activeMeta.fps}Hz)
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Right Precision Telemetry & RBAC Role Control */}
      <div className="flex items-center gap-2 text-[11px] shrink-0">
        <div className="hidden 2xl:flex items-center gap-1.5 px-2 py-0.5 rounded bg-surface-850 border border-surface-700 text-zinc-400">
          <Keyboard className="w-3 h-3 text-zinc-500" />
          <span className="font-mono text-[10px]">
            空格 播放/暂停 · ←/→ 单帧 · [/] 切换异常
          </span>
        </div>

        {/* Data Source Indicator */}
        <button
          type="button"
          onClick={() => setShowLoginModal(true)}
          className={`flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10.5px] transition-colors ${
            mode === 'api'
              ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/20'
              : 'bg-surface-850 text-zinc-400 border-surface-700 hover:text-zinc-200'
          }`}
        >
          <Server className="w-3 h-3" />
          <span>{mode === 'api' ? '在线 API · Range 206' : '离线演示模式'}</span>
        </button>

        {/* RBAC Role Switcher Pill */}
        <button
          type="button"
          onClick={() => setShowLoginModal(true)}
          className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-zinc-200 transition-colors"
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

        <div className="flex items-center divide-x divide-surface-700 rounded bg-surface-850 border border-surface-700 overflow-hidden font-mono text-[10.5px] tabular-nums">
          <div className="flex items-center gap-1.5 px-2 py-0.5">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                fps >= 55 ? 'bg-emerald-400' : 'bg-amber-400'
              }`}
            />
            <span className="text-zinc-400">渲染</span>
            <span className="text-zinc-100 font-medium">{fps} FPS</span>
          </div>
          <div className="flex items-center gap-1.5 px-2 py-0.5">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                maxVideoDriftMs < 16 ? 'bg-violet-400' : 'bg-rose-400'
              }`}
            />
            <span className="text-zinc-400">同步误差</span>
            <span className="text-zinc-100 font-medium">{maxVideoDriftMs.toFixed(1)} ms</span>
          </div>
        </div>
      </div>
    </header>
  );
}
