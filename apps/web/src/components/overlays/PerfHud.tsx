import { Cpu, Gauge, HardDrive, Radio, X } from 'lucide-react';
import { useAuthStore } from '@/store/useAuthStore';
import { usePerfStore } from '@/store/usePerfStore';

export function PerfHud() {
  const show = usePerfStore((s) => s.showPerfHud);
  const setShow = usePerfStore((s) => s.setShowPerfHud);
  const fps = usePerfStore((s) => s.fps);
  const fpsHistory = usePerfStore((s) => s.fpsHistory);
  const drawCalls = usePerfStore((s) => s.drawCalls);
  const maxVideoDriftMs = usePerfStore((s) => s.maxVideoDriftMs);
  const apiLatestMs = usePerfStore((s) => s.apiLatestMs);
  const apiP95Ms = usePerfStore((s) => s.apiP95Ms);
  const apiCount = usePerfStore((s) => s.apiLatencies.length);
  const heapUsedMb = usePerfStore((s) => s.heapUsedMb);
  const mode = useAuthStore((s) => s.mode);

  if (!show) return null;

  // Lightweight inline SVG sparkline for 1Hz FPS history
  const w = 224;
  const h = 34;
  const points = fpsHistory
    .map((val, idx) => {
      const x = fpsHistory.length > 1 ? (idx / (fpsHistory.length - 1)) * w : w;
      const clamped = Math.min(Math.max(val, 0), 75);
      const y = h - (clamped / 75) * (h - 4) - 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <div className="fixed bottom-16 right-4 z-[150] w-64 rounded-md bg-surface-900/95 backdrop-blur-md border border-surface-600 shadow-2xl shadow-black/70 overflow-hidden text-[11px]">
      {/* Header */}
      <div className="px-2.5 py-1.5 bg-surface-850 border-b border-surface-700 flex items-center justify-between">
        <span className="flex items-center gap-1.5 font-medium text-zinc-200">
          <Gauge className="w-3.5 h-3.5 text-violet-400" />
          实时性能遥测（PerfHUD）
        </span>
        <button
          type="button"
          onClick={() => setShow(false)}
          className="p-0.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-surface-700"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Metrics Body */}
      <div className="p-2.5 space-y-2.5 font-mono tabular-nums">
        {/* FPS + Sparkline */}
        <div>
          <div className="flex items-center justify-between text-[10.5px] mb-1">
            <span className="text-zinc-400">3D 渲染帧率 / DrawCalls</span>
            <span className={fps >= 55 ? 'text-emerald-400 font-semibold' : 'text-amber-400 font-semibold'}>
              {fps} FPS · {drawCalls} DC
            </span>
          </div>
          <div className="rounded bg-surface-950 border border-surface-700 p-1">
            <svg width={w} height={h} className="w-full h-[34px] block">
              <line x1="0" y1={h - (60 / 75) * (h - 4) - 2} x2={w} y2={h - (60 / 75) * (h - 4) - 2} stroke="#262b38" strokeDasharray="3 3" />
              <polyline
                fill="none"
                stroke="#8b5cf6"
                strokeWidth="1.6"
                points={points}
              />
            </svg>
          </div>
        </div>

        {/* Key telemetry rows */}
        <div className="grid grid-cols-2 gap-1.5 text-[10.5px]">
          <div className="rounded bg-surface-850 border border-surface-700 p-1.5">
            <div className="text-zinc-500 text-[9.5px] flex items-center gap-1">
              <Radio className="w-2.5 h-2.5 text-violet-400" /> 多模态同步漂移
            </div>
            <div className={maxVideoDriftMs < 16 ? 'text-emerald-300 font-semibold mt-0.5' : 'text-rose-400 font-semibold mt-0.5'}>
              {maxVideoDriftMs.toFixed(1)} ms
            </div>
          </div>

          <div className="rounded bg-surface-850 border border-surface-700 p-1.5">
            <div className="text-zinc-500 text-[9.5px] flex items-center gap-1">
              <Cpu className="w-2.5 h-2.5 text-sky-400" /> API P95 / 最近
            </div>
            <div className="text-sky-300 font-semibold mt-0.5">
              {apiP95Ms} / {apiLatestMs} ms
            </div>
          </div>

          <div className="rounded bg-surface-850 border border-surface-700 p-1.5">
            <div className="text-zinc-500 text-[9.5px] flex items-center gap-1">
              <HardDrive className="w-2.5 h-2.5 text-amber-400" /> JS 堆内存
            </div>
            <div className="text-zinc-200 font-semibold mt-0.5">
              {heapUsedMb !== null ? `${heapUsedMb} MB` : '浏览器未暴露'}
            </div>
          </div>

          <div className="rounded bg-surface-850 border border-surface-700 p-1.5">
            <div className="text-zinc-500 text-[9.5px]">API 请求计数</div>
            <div className="text-zinc-200 font-semibold mt-0.5">
              {apiCount} 次 · {mode === 'api' ? '在线' : '离线'}
            </div>
          </div>
        </div>

        <div className="text-[9.5px] text-zinc-500 border-t border-surface-700/70 pt-1.5 flex items-center justify-between">
          <span>状态解耦：MasterClock 直驱</span>
          <span className="text-emerald-400">0 高频重渲染</span>
        </div>
      </div>
    </div>
  );
}
