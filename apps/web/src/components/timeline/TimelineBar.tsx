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
import { useEpisodeStore } from '@/store/useEpisodeStore';

const PLAYBACK_RATES = [0.25, 0.5, 1, 2];

/**
 * Rerun-inspired precision bottom timeline bar.
 * ARCHITECTURAL RED LINE: Timecode text, frame counter, and canvas playhead are updated
 * imperatively via refs from MasterClock.subscribeTick(), resulting in 0 React re-renders during playback.
 */
export function TimelineBar() {
  const [meta, setMeta] = useState<ClockMetaState>(() => masterClock.getMeta());
  const activeMeta = useEpisodeStore((s) => s.activeMeta);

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

      // Rerun obsidian ruler background
      ctx.fillStyle = '#0c0e13';
      ctx.fillRect(0, 0, cssW, cssH);

      const safeDur = Math.max(durationSec, 1e-4);
      const progressRatio = Math.min(Math.max(timeSec / safeDur, 0), 1);

      // Top time ruler lane (0..14px)
      const rulerH = 14;
      ctx.fillStyle = '#12151c';
      ctx.fillRect(0, 0, cssW, rulerH);
      ctx.strokeStyle = '#20242e';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, rulerH + 0.5);
      ctx.lineTo(cssW, rulerH + 0.5);
      ctx.stroke();

      // Major & minor ruler ticks
      const majorStep = safeDur > 40 ? 10 : safeDur > 15 ? 2 : 1;
      const minorStep = majorStep / 2;
      ctx.font = '500 9px JetBrains Mono, monospace';
      for (let s = 0; s <= safeDur + 0.001; s += minorStep) {
        const x = (s / safeDur) * cssW;
        const isMajor = Math.abs(s % majorStep) < 1e-3;
        ctx.fillStyle = isMajor ? '#454d60' : '#252a36';
        ctx.fillRect(Math.round(x), isMajor ? 2 : 8, 1, isMajor ? rulerH - 2 : rulerH - 8);
        if (isMajor && x < cssW - 24) {
          ctx.fillStyle = '#737c91';
          ctx.fillText(`${s.toFixed(0)}s`, x + 3, 10);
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

    return () => {
      unsubTick();
      window.removeEventListener('resize', onResize);
    };
  }, [activeMeta?.episodeId]);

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

      {/* Rerun-style Dual-Lane Ruler + Anomaly Scrubber */}
      <div className="flex-1 h-9 relative rounded overflow-hidden border border-surface-700 cursor-ew-resize">
        <canvas
          ref={canvasRef}
          onMouseDown={(e) => {
            isDraggingRef.current = true;
            seekFromClientX(e.clientX);
          }}
          className="w-full h-full block"
        />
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
