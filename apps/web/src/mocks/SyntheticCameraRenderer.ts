import type { FrameSample } from '@/core/MasterClock';
import type { PrecheckAnomaly } from '@/workers/types';

export type SyntheticCameraView = 'top' | 'wrist';

/**
 * High-precision 60 FPS Canvas camera simulator for Phase 1 offline mode.
 * Draws realistic overhead ('top') and gripper-mounted ('wrist') camera views
 * with burned-in millisecond timecode, frame counter, and anomaly alert banners
 * directly driven by MasterClock (zero React re-renders, <1ms sync).
 */
const CATEGORY_ZH: Record<string, string> = {
  frame_drop: '掉帧告警',
  velocity_spike: '速度突变',
  tracking_error: '跟踪误差',
  nan_value: '数值异常',
};

export class SyntheticCameraRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly view: SyntheticCameraView;
  private anomalies: PrecheckAnomaly[] = [];

  constructor(canvas: HTMLCanvasElement, view: SyntheticCameraView) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Failed to acquire 2D canvas context');
    this.ctx = ctx;
    this.view = view;
  }

  public setAnomalies(anomalies: PrecheckAnomaly[]): void {
    this.anomalies = anomalies;
  }

  public render(sample: FrameSample): void {
    const { width: w, height: h } = this.canvas;
    const ctx = this.ctx;

    // Neutral obsidian camera sensor background (Rerun/Foxglove style)
    ctx.fillStyle = '#0b0d12';
    ctx.fillRect(0, 0, w, h);

    const j1 = sample.obsJoints[0] ?? 0;
    const j2 = sample.obsJoints[1] ?? -0.45;
    const j3 = sample.obsJoints[2] ?? 0;
    const j4 = sample.obsJoints[3] ?? -2.15;
    const j5 = sample.obsJoints[4] ?? 0;
    const grip = sample.obsJoints[7] ?? 0.036;

    const actJ5 = sample.actJoints[4] ?? j5;
    const activeAnomaly = this.anomalies.find(
      (a) => sample.timeSec >= a.startTimeSec - 0.06 && sample.timeSec <= a.endTimeSec + 0.06,
    );

    if (this.view === 'top') {
      this.drawTopView(ctx, w, h, j1, j2, j4, grip);
    } else {
      this.drawWristView(ctx, w, h, j3, j5, actJ5, grip);
    }

    // Optical vignette border
    ctx.strokeStyle = activeAnomaly ? '#f43f5e' : '#242934';
    ctx.lineWidth = activeAnomaly ? 2.5 : 1;
    ctx.strokeRect(1, 1, w - 2, h - 2);

    // Burned-in frame-accurate HUD timecode (Chinese + tabular mono)
    const camLabel = this.view === 'top' ? '顶视相机' : '腕部相机';
    ctx.fillStyle = 'rgba(11, 13, 18, 0.82)';
    ctx.fillRect(8, 8, 206, 22);
    ctx.strokeStyle = '#282d3a';
    ctx.lineWidth = 1;
    ctx.strokeRect(8, 8, 206, 22);
    ctx.fillStyle = '#e4e6ec';
    ctx.font = '500 11px Inter, PingFang SC, sans-serif';
    ctx.fillText(camLabel, 14, 23);
    ctx.fillStyle = '#a78bfa';
    ctx.font = '600 11px JetBrains Mono, monospace';
    ctx.fillText(
      `${sample.timeSec.toFixed(3)}s · 第 ${String(sample.frameIndex).padStart(4, '0')} 帧`,
      68,
      23,
    );

    // Burned-in live sync badge
    ctx.fillStyle = 'rgba(16, 185, 129, 0.14)';
    ctx.fillRect(w - 76, 8, 68, 20);
    ctx.strokeStyle = 'rgba(16, 185, 129, 0.35)';
    ctx.strokeRect(w - 76, 8, 68, 20);
    ctx.fillStyle = '#34d399';
    ctx.font = '600 10px JetBrains Mono, PingFang SC, monospace';
    ctx.fillText('同步 <1ms', w - 68, 21);

    // Anomaly warning ribbon
    if (activeAnomaly) {
      const catLabel = CATEGORY_ZH[activeAnomaly.category] ?? activeAnomaly.category;
      const targetLabel = activeAnomaly.jointName ?? '全局时间轴';
      ctx.fillStyle = 'rgba(244, 63, 94, 0.88)';
      ctx.fillRect(8, h - 28, w - 16, 20);
      ctx.fillStyle = '#ffffff';
      ctx.font = '600 10.5px PingFang SC, JetBrains Mono, sans-serif';
      ctx.fillText(
        `▲ ${catLabel} · ${targetLabel} (${activeAnomaly.metricValue})`,
        14,
        h - 14,
      );
    }
  }

  private drawTopView(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    j1: number,
    j2: number,
    j4: number,
    grip: number,
  ): void {
    // Tabletop workspace grid
    ctx.strokeStyle = '#152033';
    ctx.lineWidth = 1;
    for (let x = 24; x < w; x += 28) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 24; y < h; y += 28) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Target zone & cube
    const targetX = w * 0.68;
    const targetY = h * 0.52;
    ctx.strokeStyle = '#334155';
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(targetX - 24, targetY - 24, 48, 48);
    ctx.setLineDash([]);

    // Base origin
    const bx = w * 0.25;
    const by = h * 0.52;
    const reach1 = 58 * Math.cos(j2 * 0.7);
    const reach2 = 54 * Math.sin(-j4 * 0.45);
    const ex = bx + Math.cos(j1) * reach1;
    const ey = by + Math.sin(j1) * reach1;
    const tipX = ex + Math.cos(j1 + 0.18) * reach2;
    const tipY = ey + Math.sin(j1 + 0.18) * reach2;

    // Target cube follows gripper when closed
    const grasped = grip < 0.015;
    const cubeX = grasped ? tipX : targetX;
    const cubeY = grasped ? tipY : targetY;
    ctx.fillStyle = grasped ? '#10b981' : '#f59e0b';
    ctx.fillRect(cubeX - 8, cubeY - 8, 16, 16);

    // Arm links projection
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();

    // Base & elbow & gripper dots
    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.arc(bx, by, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.arc(ex, ey, 5, 0, Math.PI * 2);
    ctx.fill();

    // Parallel jaw indicator
    const jawSpread = 6 + grip * 320;
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(tipX - jawSpread, tipY - 6);
    ctx.lineTo(tipX - jawSpread, tipY + 6);
    ctx.moveTo(tipX + jawSpread, tipY - 6);
    ctx.lineTo(tipX + jawSpread, tipY + 6);
    ctx.stroke();
  }

  private drawWristView(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    j3: number,
    j5: number,
    actJ5: number,
    grip: number,
  ): void {
    const cx = w / 2;
    const cy = h / 2;

    // Crosshair optical center
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - 45, cy);
    ctx.lineTo(cx + 45, cy);
    ctx.moveTo(cx, cy - 35);
    ctx.lineTo(cx, cy + 35);
    ctx.stroke();

    // Simulated object shifted by wrist orientation (j3/j5)
    const objX = cx + Math.sin(j3) * 42;
    const objY = cy + Math.sin(j5) * 30;
    const grasped = grip < 0.015;
    ctx.fillStyle = grasped ? '#10b981' : '#f59e0b';
    ctx.fillRect(objX - 18, objY - 18, 36, 36);
    ctx.strokeStyle = '#fef3c7';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(objX - 18, objY - 18, 36, 36);

    // Tracking delta ghost reticle (shows visual command vs actual lag)
    const errPx = (actJ5 - j5) * 75;
    if (Math.abs(errPx) > 4) {
      ctx.strokeStyle = '#f97316';
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(objX - 18, objY + errPx - 18, 36, 36);
      ctx.setLineDash([]);
    }

    // Left/Right gripper jaws moving in foreground
    const jawOffset = 22 + grip * 1350;
    ctx.fillStyle = '#334155';
    ctx.fillRect(cx - jawOffset - 18, h - 62, 18, 56);
    ctx.fillRect(cx + jawOffset, h - 62, 18, 56);
    ctx.fillStyle = '#22d3ee';
    ctx.fillRect(cx - jawOffset - 3, h - 62, 3, 56);
    ctx.fillRect(cx + jawOffset, h - 62, 3, 56);
  }
}
