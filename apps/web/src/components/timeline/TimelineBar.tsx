import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import { masterClock, type ClockMetaState } from '@/core/MasterClock';
import { resolveApiUrl } from '@/services/apiClient';
import { useAuthStore } from '@/store/useAuthStore';
import { useEpisodeStore } from '@/store/useEpisodeStore';
import { useThemeStore } from '@/store/useThemeStore';

const PLAYBACK_RATES = [0.25, 0.5, 1, 2];

/**
 * Rerun-inspired precision bottom timeline bar.
 * ARCHITECTURAL RED LINE: Timecode text, frame counter, and canvas playhead are updated
 * imperatively via refs from MasterClock.subscribeTick(), resulting in 0 React re-renders during playback.
 */
export function TimelineBar() {
  const [meta, setMeta] = useState<ClockMetaState>(() => masterClock.getMeta());
  const activeMeta = useEpisodeStore((s) => s.activeMeta);
  const theme = useThemeStore((s) => s.theme);
  const token = useAuthStore((s) => s.token);
  const mode = useAuthStore((s) => s.mode);

  // Imperative DOM refs for zero-React-re-render hover thumbnail sprite preview
  const hoverTooltipRef = useRef<HTMLDivElement | null>(null);
  const hoverSpriteRef = useRef<HTMLDivElement | null>(null);
  const hoverTimeRef = useRef<HTMLSpanElement | null>(null);
  const hoverTagRef = useRef<HTMLDivElement | null>(null);

  const hasSpriteVideo =
    mode === 'api' &&
    Boolean(token) &&
    Boolean(activeMeta?.episodeId) &&
    Object.keys(activeMeta?.videoUrls ?? {}).length > 0;
  const spriteUrl =
    hasSpriteVideo && activeMeta && token
      ? resolveApiUrl(
          `/api/v1/media/episodes/${activeMeta.episodeId}/sprite.jpg?token=${encodeURIComponent(token)}`,
        )
      : null;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const timeTextRef = useRef<HTMLSpanElement | null>(null);
  const frameTextRef = useRef<HTMLSpanElement | null>(null);
  const isDraggingRef = useRef(false);
  const renderCountRef = useRef(0);
  renderCountRef.current += 1;

  useEffect(() => {
    return masterClock.subscribeMeta((next) => {
      setMeta(next);
    });
  }, []);

  useEffect(() => {
    const drawScrubber = (timeSec: number, durationSec: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      const cssW = canvas.clientWidth;
      const cssH = canvas.clientHeight;
      if (cssW <= 0 || cssH <= 0) return;

      const targetW = Math.round(cssW * dpr);
      const targetH = Math.round(cssH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.scale(dpr, dpr);

      // Theme-aware Rerun ruler background (Dark obsidian / Light alabaster)
      const isLight = useThemeStore.getState().theme === 'light';
      ctx.fillStyle = isLight ? '#f8fafc' : '#0c0e13';
      ctx.fillRect(0, 0, cssW, cssH);

      const safeDur = Math.max(durationSec, 1e-4);
      const progressRatio = Math.min(Math.max(timeSec / safeDur, 0), 1);

      // Top time ruler lane (0..16px)
      const rulerH = 16;
      ctx.fillStyle = isLight ? '#eef2f8' : '#141822';
      ctx.fillRect(0, 0, cssW, rulerH);
      ctx.strokeStyle = isLight ? '#cbd5e1' : '#2a3040';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, rulerH + 0.5);
      ctx.lineTo(cssW, rulerH + 0.5);
      ctx.stroke();

      // Major & minor ruler ticks (high-contrast legible labels)
      const majorStep = safeDur > 40 ? 10 : safeDur > 15 ? 2 : 1;
      const minorStep = majorStep / 2;
      ctx.font = '600 11px JetBrains Mono, monospace';
      for (let s = 0; s <= safeDur + 0.001; s += minorStep) {
        const x = (s / safeDur) * cssW;
        const isMajor = Math.abs(s % majorStep) < 1e-3;
        ctx.fillStyle = isLight
          ? isMajor
            ? '#64748b'
            : '#cbd5e1'
          : isMajor
            ? '#64748b'
            : '#333b4d';
        ctx.fillRect(Math.round(x), isMajor ? 2 : 9, 1, isMajor ? rulerH - 2 : rulerH - 9);
        if (isMajor && x < cssW - 28) {
          ctx.fillStyle = isLight ? '#334155' : '#cbd5e1';
          ctx.fillText(`${s.toFixed(0)}s`, x + 4, 12);
        }
      }

      // Played progress tint in track lane
      const trackTop = rulerH + 1;
      const trackH = cssH - trackTop;
      ctx.fillStyle = 'rgba(139, 92, 246, 0.16)';
      ctx.fillRect(0, trackTop, progressRatio * cssW, trackH);

      // Anomaly spans & pins
      const anomalies = masterClock.getBuffer()?.payload.anomalies ?? [];
      for (const ann of anomalies) {
        const x1 = (ann.startTimeSec / safeDur) * cssW;
        const x2 = (ann.endTimeSec / safeDur) * cssW;
        const w = Math.max(x2 - x1, 4);
        ctx.fillStyle =
          ann.category === 'frame_drop'
            ? '#f43f5e'
            : ann.category === 'velocity_spike'
              ? '#f97316'
              : '#eab308';
        ctx.fillRect(x1, trackTop + 3, w, trackH - 10);
      }

      // M2 Timeline Event subtask spans (bottom 4px lane)
      const events = useEpisodeStore.getState().timelineEvents;
      for (const ev of events) {
        const x1 = (ev.start_time_sec / safeDur) * cssW;
        const x2 = (ev.end_time_sec / safeDur) * cssW;
        const w = Math.max(x2 - x1, 6);
        ctx.fillStyle = ev.color || '#38bdf8';
        ctx.fillRect(x1, cssH - 4, w, 3);
      }

      // Crisp electric violet playhead needle + diamond cap
      const px = progressRatio * cssW;
      ctx.fillStyle = '#a78bfa';
      ctx.fillRect(px - 0.75, 0, 1.5, cssH);
      ctx.beginPath();
      ctx.moveTo(px - 4.5, 0);
      ctx.lineTo(px + 4.5, 0);
      ctx.lineTo(px, 6);
      ctx.closePath();
      ctx.fill();

      ctx.restore();
    };

    const unsubTick = masterClock.subscribeTick((sample) => {
      if (timeTextRef.current) {
        timeTextRef.current.textContent = `${sample.timeSec.toFixed(3)}s / ${sample.durationSec.toFixed(2)}s`;
      }
      if (frameTextRef.current) {
        frameTextRef.current.textContent = `第 ${String(sample.frameIndex).padStart(4, '0')} 帧`;
      }
      drawScrubber(sample.timeSec, sample.durationSec);
    });

    const onResize = () => {
      const m = masterClock.getMeta();
      drawScrubber(masterClock.getCurrentTime(), m.durationSec);
    };
    window.addEventListener('resize', onResize);
    onResize();

    return () => {
      unsubTick();
      window.removeEventListener('resize', onResize);
    };
  }, [activeMeta?.episodeId, theme]);

  const seekFromClientX = (clientX: number) => {
    const canvas = canvasRef.current;
    if (!canvas || meta.durationSec <= 0) return;
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1);
    masterClock.seek(ratio * meta.durationSec);
  };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!isDraggingRef.current) return;
      seekFromClientX(e.clientX);
    };
    const onUp = () => {
      isDraggingRef.current = false;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [meta.durationSec]);

  return (
    <div className="h-[52px] shrink-0 bg-surface-900 border-t border-surface-700 px-3 flex items-center gap-3">
      {/* Compact Precision Transport Controls */}
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          title="上一个异常点 ([)"
          onClick={() => masterClock.jumpToAnomaly(-1)}
          className="p-1.5 rounded bg-surface-850 hover:bg-surface-700 text-amber-300 border border-surface-700 transition-colors"
        >
          <SkipBack className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title="上一帧 (←)"
          onClick={() => masterClock.stepFrame(-1)}
          className="p-1.5 rounded bg-surface-850 hover:bg-surface-700 text-zinc-300 border border-surface-700 transition-colors"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title="播放 / 暂停 (空格)"
          onClick={() => masterClock.togglePlay()}
          className="px-3 py-1.5 rounded bg-violet-600 hover:bg-violet-500 text-white font-medium flex items-center gap-1 text-xs transition-colors shadow-sm shadow-violet-950/60"
        >
          {meta.isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
          <span>{meta.isPlaying ? '暂停' : '播放'}</span>
        </button>
        <button
          type="button"
          title="下一帧 (→)"
          onClick={() => masterClock.stepFrame(1)}
          className="p-1.5 rounded bg-surface-850 hover:bg-surface-700 text-zinc-300 border border-surface-700 transition-colors"
        >
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title="下一个异常点 (])"
          onClick={() => masterClock.jumpToAnomaly(1)}
          className="p-1.5 rounded bg-surface-850 hover:bg-surface-700 text-amber-300 border border-surface-700 transition-colors"
        >
          <SkipForward className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Zero-React-Render Timecode Readout */}
      <div className="flex flex-col font-mono text-[11px] leading-tight shrink-0 w-36 tabular-nums">
        <span ref={timeTextRef} className="text-violet-300 font-semibold">
          0.000s / {meta.durationSec.toFixed(2)}s
        </span>
        <span className="text-[10px] text-zinc-400 flex items-center gap-2">
          <span ref={frameTextRef}>第 0000 帧</span>
          <span
            className="text-zinc-500"
            title="React 重渲染计数（连续播放期间保持恒定，证明 0 高频重渲染）"
          >
            渲染:{renderCountRef.current}
          </span>
        </span>
      </div>

      {/* Rerun-style Dual-Lane Ruler + Anomaly Scrubber + Imperative Hover Sprite Preview */}
      <div className="flex-1 h-9 relative">
        <div className="w-full h-full rounded overflow-hidden border border-surface-700 cursor-ew-resize">
          <canvas
            ref={canvasRef}
            onMouseDown={(e) => {
              isDraggingRef.current = true;
              seekFromClientX(e.clientX);
            }}
            onMouseMove={(e) => {
              const canvas = canvasRef.current;
              const tip = hoverTooltipRef.current;
              if (!canvas || !tip || meta.durationSec <= 0) return;
              const rect = canvas.getBoundingClientRect();
              const relX = Math.min(Math.max(e.clientX - rect.left, 0), rect.width);
              const ratio = relX / Math.max(rect.width, 1);
              const tSec = ratio * meta.durationSec;
              const fps = activeMeta?.fps ?? 30;
              const fIdx = Math.round(tSec * fps);

              tip.style.display = 'block';
              const clampedLeft = Math.min(Math.max(relX, 86), Math.max(rect.width - 86, 86));
              tip.style.left = `${clampedLeft}px`;

              if (hoverTimeRef.current) {
                hoverTimeRef.current.textContent = `${tSec.toFixed(2)}s · 第 ${fIdx} 帧`;
              }
              if (hoverSpriteRef.current && spriteUrl) {
                const idx = Math.min(19, Math.max(0, Math.floor(ratio * 20)));
                const col = idx % 5;
                const row = Math.floor(idx / 5);
                hoverSpriteRef.current.style.backgroundImage = `url("${spriteUrl}")`;
                hoverSpriteRef.current.style.backgroundPosition = `-${col * 160}px -${row * 90}px`;
              }
              if (hoverTagRef.current) {
                const anns = masterClock.getBuffer()?.payload.anomalies ?? [];
                const hitAnn = anns.find(
                  (a) => tSec >= a.startTimeSec - 0.15 && tSec <= a.endTimeSec + 0.15,
                );
                const evs = useEpisodeStore.getState().timelineEvents;
                const hitEv = evs.find(
                  (ev) => tSec >= ev.start_time_sec && tSec <= ev.end_time_sec,
                );
                if (hitAnn) {
                  hoverTagRef.current.style.display = 'block';
                  hoverTagRef.current.textContent = `⚠ ${hitAnn.comment}`;
                } else if (hitEv) {
                  hoverTagRef.current.style.display = 'block';
                  hoverTagRef.current.textContent = `● ${hitEv.label}`;
                } else {
                  hoverTagRef.current.style.display = 'none';
                }
              }
            }}
            onMouseLeave={() => {
              if (hoverTooltipRef.current) {
                hoverTooltipRef.current.style.display = 'none';
              }
            }}
            className="w-full h-full block"
          />
        </div>

        {/* Floating Thumbnail Sprite Preview Tooltip (z-[185], 0 React re-renders) */}
        <div
          ref={hoverTooltipRef}
          style={{ display: 'none', transform: 'translateX(-50%)' }}
          className="absolute bottom-[46px] z-[185] pointer-events-none rounded-lg bg-surface-900 border border-surface-600 shadow-2xl shadow-black/70 overflow-hidden w-[166px] p-0.5"
        >
          {spriteUrl ? (
            <div
              ref={hoverSpriteRef}
              style={{
                width: '160px',
                height: '90px',
                backgroundSize: '800px 360px',
                backgroundRepeat: 'no-repeat',
              }}
              className="rounded bg-black"
            />
          ) : (
            <div className="w-[160px] h-[52px] rounded bg-surface-950 flex items-center justify-center text-[10.5px] font-mono text-zinc-400">
              时间轴实时定位预览
            </div>
          )}
          <div className="px-1.5 py-1 text-center">
            <span ref={hoverTimeRef} className="font-mono text-[11px] font-semibold text-violet-300">
              0.00s
            </span>
            <div
              ref={hoverTagRef}
              style={{ display: 'none' }}
              className="text-[10px] text-amber-300 truncate mt-0.5"
            />
          </div>
        </div>
      </div>

      {/* Anomaly Counter & Segmented Speed Control */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => masterClock.jumpToAnomaly(1)}
          className="flex items-center gap-1 px-2 py-1 rounded bg-surface-850 border border-surface-700 text-[11px] font-mono text-amber-300 hover:border-amber-500/50 transition-colors tabular-nums"
          title="跳转至下一个异常点 (])"
        >
          <AlertCircle className="w-3.5 h-3.5" />
          <span>{activeMeta?.anomalies.length ?? 0} 处异常</span>
        </button>

        <div className="flex items-center bg-surface-850 rounded border border-surface-700 p-0.5 text-[10.5px] font-mono tabular-nums">
          {PLAYBACK_RATES.map((rate) => (
            <button
              key={rate}
              type="button"
              onClick={() => masterClock.setPlaybackRate(rate)}
              className={`px-1.5 py-0.5 rounded transition-colors ${
                Math.abs(meta.playbackRate - rate) < 1e-4
                  ? 'bg-violet-500/25 text-violet-200 font-semibold'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {rate}×
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
