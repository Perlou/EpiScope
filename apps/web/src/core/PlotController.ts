import uPlot from 'uplot';
import { evaluatePlotExpression } from '@/core/ExpressionEngine';
import type { PrecheckAnomaly } from '@/workers/types';
import type { TimelineBuffer } from './TimelineBuffer';

const JOINT_COLORS = [
  '#8b5cf6', // Foxglove violet
  '#38bdf8', // Rerun ice cyan
  '#34d399', // emerald
  '#fbbf24', // amber
  '#f472b6', // pink
  '#60a5fa', // sky blue
  '#fb923c', // coral orange
  '#9ca3af', // neutral gray (gripper)
];

const ANOMALY_COLORS: Record<string, string> = {
  frame_drop: 'rgba(244, 63, 94, 0.28)',
  velocity_spike: 'rgba(249, 115, 22, 0.30)',
  tracking_error: 'rgba(250, 204, 21, 0.24)',
  nan_value: 'rgba(239, 68, 68, 0.45)',
};

const EXPR_COLORS = ['#e879f9', '#a3e635', '#facc15', '#fb7185'];

export interface PlotConfigState {
  selectedJointIndices: number[];
  showAction: boolean;
  showErrorMode: boolean;
  highlightedJointName: string | null;
  customExpressions: string[];
}

/**
 * Pure TS imperative uPlot wrapper.
 * - Zero-copy feeds SoA Float32Array subarrays into uPlot.
 * - Overlays observation.state (solid) vs action (dashed) for tracking error inspection.
 * - Renders precheck anomaly bands & a 60 FPS direct-driven vertical playhead cursor.
 */
export class PlotController {
  private readonly container: HTMLElement;
  private readonly onSeekCb: (timeSec: number) => void;
  private plot: uPlot | null = null;
  private buffer: TimelineBuffer | null = null;
  private anomalies: PrecheckAnomaly[] = [];
  private cursorTimeSec = 0;
  private theme: 'dark' | 'light' = 'dark';
  private config: PlotConfigState = {
    selectedJointIndices: [0, 1, 2],
    showAction: true,
    showErrorMode: false,
    highlightedJointName: null,
    customExpressions: [],
  };
  private readonly resizeObserver: ResizeObserver;
  private isPointerScrubbing = false;
  private readonly handleWindowMouseUp = () => {
    this.isPointerScrubbing = false;
  };

  constructor(container: HTMLElement, onSeek: (timeSec: number) => void) {
    this.container = container;
    this.onSeekCb = onSeek;
    window.addEventListener('mouseup', this.handleWindowMouseUp);

    this.resizeObserver = new ResizeObserver(() => {
      if (!this.plot) return;
      const w = Math.max(this.container.clientWidth - 4, 160);
      const h = Math.max(this.container.clientHeight - 54, 96);
      this.plot.setSize({ width: w, height: h });
    });
    this.resizeObserver.observe(container);
  }

  public setEpisode(buffer: TimelineBuffer, anomalies?: PrecheckAnomaly[]): void {
    this.buffer = buffer;
    this.anomalies = anomalies ?? buffer.payload.anomalies;
    this.rebuildPlot();
  }

  public setAnomalies(anomalies: PrecheckAnomaly[]): void {
    this.anomalies = anomalies;
    this.plot?.redraw(false, false);
  }

  public updateConfig(next: Partial<PlotConfigState>): void {
    this.config = { ...this.config, ...next };
    this.rebuildPlot();
  }

  public setTheme(theme: 'dark' | 'light'): void {
    if (this.theme === theme) return;
    this.theme = theme;
    if (this.buffer) {
      this.rebuildPlot();
    }
  }

  /**
   * 60 FPS imperative cursor update directly from MasterClock (no React re-render).
   */
  public setCursorTime(timeSec: number): void {
    this.cursorTimeSec = timeSec;
    if (this.plot) {
      this.plot.redraw(false, false);
    }
  }

  /**
   * Focus/zoom X-axis around an anomaly timestamp (e.g. from seek_viewport or anomaly click).
   */
  public focusWindow(centerTimeSec: number, windowSec = 3.0): void {
    if (!this.plot || !this.buffer) return;
    const half = windowSec / 2;
    const min = Math.max(this.buffer.startTimeSec, centerTimeSec - half);
    const max = Math.min(this.buffer.endTimeSec, centerTimeSec + half);
    if (max - min > 0.1) {
      this.plot.setScale('x', { min, max });
    }
  }

  public resetZoom(): void {
    if (!this.plot || !this.buffer) return;
    this.plot.setScale('x', {
      min: this.buffer.startTimeSec,
      max: this.buffer.endTimeSec,
    });
  }

  private rebuildPlot(): void {
    if (this.plot) {
      this.plot.destroy();
      this.plot = null;
    }
    this.container.innerHTML = '';
    if (!this.buffer || this.buffer.numFrames === 0) return;

    const buf = this.buffer;
    const series: uPlot.Series[] = [{ label: '时间 (s)' }];
    const data: uPlot.AlignedData = [buf.getTimestamps()];

    const indices =
      this.config.selectedJointIndices.length > 0
        ? this.config.selectedJointIndices
        : [0];

    for (const jIdx of indices) {
      if (jIdx < 0 || jIdx >= buf.numJoints) continue;
      const jointName = buf.payload.jointNames[jIdx];
      const isHighlighted = this.config.highlightedJointName === jointName;
      const color = isHighlighted
        ? '#f97316'
        : JOINT_COLORS[jIdx % JOINT_COLORS.length];

      const shortName = jointName
        .replace('panda_joint', 'J')
        .replace('panda_finger_joint1', '夹爪');

      if (this.config.showErrorMode) {
        data.push(buf.computeTrackingErrorChannel(jIdx));
        series.push({
          label: `误差 ${shortName}`,
          stroke: color,
          width: isHighlighted ? 2.5 : 1.75,
          fill: `${color}22`,
        });
      } else {
        // Zero-copy subarray directly from SoA Float32Array
        data.push(buf.getObsChannel(jIdx));
        series.push({
          label: `实际 ${shortName}`,
          stroke: color,
          width: isHighlighted ? 2.5 : 1.75,
        });

        if (this.config.showAction) {
          data.push(buf.getActionChannel(jIdx));
          series.push({
            label: `指令 ${shortName}`,
            stroke: color,
            width: isHighlighted ? 1.9 : 1.3,
            dash: [4, 4],
            alpha: 0.72,
          });
        }
      }
    }

    // Evaluate Foxglove-style custom math expressions safely on SoA channels
    for (let eIdx = 0; eIdx < this.config.customExpressions.length; eIdx++) {
      const expr = this.config.customExpressions[eIdx];
      try {
        const computed = evaluatePlotExpression(expr, buf);
        data.push(computed);
        series.push({
          label: `ƒ(${expr})`,
          stroke: EXPR_COLORS[eIdx % EXPR_COLORS.length],
          width: 2.0,
        });
      } catch {
        // Invalid expressions are surfaced in the UI input bar
      }
    }

    const width = Math.max(this.container.clientWidth - 4, 240);
    const height = Math.max(this.container.clientHeight - 54, 96);

    const anomalyAndPlayheadPlugin: uPlot.Plugin = {
      hooks: {
        draw: [
          (u) => {
            const ctx = u.ctx;
            const { left, top, width: plotW, height: plotH } = u.bbox;
            ctx.save();
            ctx.beginPath();
            ctx.rect(left, top, plotW, plotH);
            ctx.clip();

            // 1. Draw anomaly highlight regions & markers
            for (const ann of this.anomalies) {
              const x1 = u.valToPos(ann.startTimeSec, 'x', true);
              const x2 = u.valToPos(ann.endTimeSec, 'x', true);
              const w = Math.max(x2 - x1, 4);
              ctx.fillStyle = ANOMALY_COLORS[ann.category] ?? 'rgba(244, 63, 94, 0.22)';
              ctx.fillRect(x1, top, w, plotH);

              // Top colored indicator tick
              ctx.fillStyle =
                ann.severity === 'critical' ? '#f43f5e' : '#f59e0b';
              ctx.fillRect(x1, top, Math.max(w, 3), 4);
            }

            // 2. Draw 60 FPS MasterClock playhead cursor (Foxglove violet)
            const cx = u.valToPos(this.cursorTimeSec, 'x', true);
            if (cx >= left && cx <= left + plotW) {
              ctx.strokeStyle = '#a78bfa';
              ctx.lineWidth = 1.8;
              ctx.beginPath();
              ctx.moveTo(cx, top);
              ctx.lineTo(cx, top + plotH);
              ctx.stroke();

              // Small top diamond/triangle marker
              ctx.fillStyle = '#a78bfa';
              ctx.beginPath();
              ctx.moveTo(cx - 4.5, top);
              ctx.lineTo(cx + 4.5, top);
              ctx.lineTo(cx, top + 6);
              ctx.closePath();
              ctx.fill();
            }

            ctx.restore();
          },
        ],
        ready: [
          (u) => {
            const over = u.over;
            const seekFromMouse = (e: MouseEvent) => {
              const rect = over.getBoundingClientRect();
              const relX = e.clientX - rect.left;
              const t = u.posToVal(relX, 'x');
              if (Number.isFinite(t)) {
                this.onSeekCb(t);
              }
            };
            over.addEventListener('mousedown', (e) => {
              if (e.button !== 0 || e.shiftKey) return;
              this.isPointerScrubbing = true;
              seekFromMouse(e);
            });
            over.addEventListener('mousemove', (e) => {
              if (!this.isPointerScrubbing) return;
              seekFromMouse(e);
            });
          },
        ],
      },
    };

    const isLight = this.theme === 'light';
    const axisStroke = isLight ? '#334155' : '#cbd5e1';
    const gridStroke = isLight ? 'rgba(100, 116, 139, 0.22)' : 'rgba(148, 163, 184, 0.16)';
    const tickStroke = isLight ? '#94a3b8' : '#475569';
    const axisFont = '11.5px JetBrains Mono, ui-monospace, monospace';

    const opts: uPlot.Options = {
      width,
      height,
      series,
      plugins: [anomalyAndPlayheadPlugin],
      cursor: {
        drag: { x: true, y: false }, // Shift-drag or drag to zoom if needed; click seeks
        points: { show: false },
      },
      scales: {
        x: { time: false },
      },
      axes: [
        {
          stroke: axisStroke,
          font: axisFont,
          grid: { stroke: gridStroke, width: 1 },
          ticks: { stroke: tickStroke },
          values: (_u, vals) => vals.map((v) => `${v.toFixed(1)}s`),
        },
        {
          stroke: axisStroke,
          font: axisFont,
          grid: { stroke: gridStroke, width: 1 },
          ticks: { stroke: tickStroke },
          values: (_u, vals) => vals.map((v) => `${v.toFixed(2)}`),
        },
      ],
    };

    this.plot = new uPlot(opts, data, this.container);
  }

  public dispose(): void {
    window.removeEventListener('mouseup', this.handleWindowMouseUp);
    this.resizeObserver.disconnect();
    if (this.plot) {
      this.plot.destroy();
      this.plot = null;
    }
  }
}
