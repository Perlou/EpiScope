import { TimelineBuffer } from './TimelineBuffer';

export interface FrameSample {
  timeSec: number;
  leftIndex: number;
  frameIndex: number;
  alpha: number;
  durationSec: number;
  obsJoints: Float32Array;
  actJoints: Float32Array;
  isPlaying: boolean;
  playbackRate: number;
}

export interface ClockMetaState {
  isPlaying: boolean;
  playbackRate: number;
  durationSec: number;
  numFrames: number;
  fps: number;
  episodeId: string | null;
}

export interface HighlightEvent {
  jointName: string | null;
  reason: string | null;
  timestampSec: number | null;
  zoomWindowSec?: number;
}

export type TickSubscriber = (sample: FrameSample) => void;
export type MetaSubscriber = (meta: ClockMetaState) => void;
export type HighlightSubscriber = (event: HighlightEvent) => void;

/**
 * Single Source of Truth high-frequency clock engine (Pure TS, zero React state).
 * Drives Three.js URDF, uPlot cursor, multi-camera video sync, and DOM ref scrubber at 60 FPS.
 */
export class MasterClock {
  private buffer: TimelineBuffer | null = null;
  private currentTimeSec = 0;
  private isPlaying = false;
  private playbackRate = 1.0;
  private loop = true;

  private rafId: number | null = null;
  private lastPerfMs = 0;
  private lastHintIdx = 0;

  // Pre-allocated scratch buffers (zero GC allocation per tick)
  private obsScratch = new Float32Array(0);
  private actScratch = new Float32Array(0);

  private readonly tickSubscribers = new Set<TickSubscriber>();
  private readonly metaSubscribers = new Set<MetaSubscriber>();
  private readonly highlightSubscribers = new Set<HighlightSubscriber>();

  private activeHighlight: HighlightEvent = {
    jointName: null,
    reason: null,
    timestampSec: null,
  };

  public loadBuffer(buffer: TimelineBuffer, initialTimeSec = 0): void {
    this.pause();
    this.buffer = buffer;
    this.lastHintIdx = 0;

    if (this.obsScratch.length !== buffer.numJoints) {
      this.obsScratch = new Float32Array(buffer.numJoints);
      this.actScratch = new Float32Array(buffer.numJoints);
    }

    this.currentTimeSec = Math.min(
      Math.max(initialTimeSec, buffer.startTimeSec),
      buffer.endTimeSec,
    );
    this.clearHighlight();
    this.emitMeta();
    this.emitSample();
  }

  public getBuffer(): TimelineBuffer | null {
    return this.buffer;
  }

  public getCurrentTime(): number {
    return this.currentTimeSec;
  }

  public getMeta(): ClockMetaState {
    return {
      isPlaying: this.isPlaying,
      playbackRate: this.playbackRate,
      durationSec: this.buffer?.payload.durationSec ?? 0,
      numFrames: this.buffer?.numFrames ?? 0,
      fps: this.buffer?.payload.fps ?? 30,
      episodeId: this.buffer?.payload.episodeId ?? null,
    };
  }

  public getHighlight(): HighlightEvent {
    return this.activeHighlight;
  }

  public subscribeTick(fn: TickSubscriber): () => void {
    this.tickSubscribers.add(fn);
    if (this.buffer) {
      // Immediately push current pose/cursor to newly mounted subscriber
      fn(this.buildSample());
    }
    return () => {
      this.tickSubscribers.delete(fn);
    };
  }

  public subscribeMeta(fn: MetaSubscriber): () => void {
    this.metaSubscribers.add(fn);
    fn(this.getMeta());
    return () => {
      this.metaSubscribers.delete(fn);
    };
  }

  public subscribeHighlight(fn: HighlightSubscriber): () => void {
    this.highlightSubscribers.add(fn);
    fn(this.activeHighlight);
    return () => {
      this.highlightSubscribers.delete(fn);
    };
  }

  public play(): void {
    if (!this.buffer || this.isPlaying) return;
    if (this.currentTimeSec >= this.buffer.endTimeSec - 1e-4) {
      this.currentTimeSec = this.buffer.startTimeSec;
      this.lastHintIdx = 0;
    }
    this.isPlaying = true;
    this.lastPerfMs = performance.now();
    this.emitMeta();
    this.scheduleRaf();
  }

  public pause(): void {
    if (!this.isPlaying && this.rafId === null) return;
    this.isPlaying = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.emitMeta();
    if (this.buffer) {
      this.emitSample();
    }
  }

  public togglePlay(): void {
    if (this.isPlaying) {
      this.pause();
    } else {
      this.play();
    }
  }

  public setPlaybackRate(rate: number): void {
    const clamped = Math.min(Math.max(rate, 0.1), 4.0);
    if (Math.abs(clamped - this.playbackRate) < 1e-6) return;
    this.playbackRate = clamped;
    this.emitMeta();
    if (this.buffer) {
      this.emitSample();
    }
  }

  public seek(timeSec: number): void {
    if (!this.buffer) return;
    this.currentTimeSec = Math.min(
      Math.max(timeSec, this.buffer.startTimeSec),
      this.buffer.endTimeSec,
    );
    this.lastPerfMs = performance.now();
    this.emitSample();
  }

  public stepFrame(deltaFrames: number): void {
    if (!this.buffer || this.buffer.numFrames === 0) return;
    this.pause();
    const ts = this.buffer.getTimestamps();
    const curIdx = this.buffer.findLeftIndex(this.currentTimeSec, this.lastHintIdx);
    const nextIdx = Math.min(Math.max(curIdx + deltaFrames, 0), this.buffer.numFrames - 1);
    this.lastHintIdx = nextIdx;
    this.currentTimeSec = ts[nextIdx];
    this.emitSample();
  }

  /**
   * Jump to previous (-1) or next (+1) precheck anomaly marker.
   * Automatically pauses, seeks, and highlights the anomaly's joint.
   */
  public jumpToAnomaly(direction: 1 | -1): void {
    if (!this.buffer) return;
    const anomalies = this.buffer.payload.anomalies;
    if (anomalies.length === 0) return;

    const eps = 0.02;
    let target = anomalies[0];
    if (direction > 0) {
      const next = anomalies.find((a) => a.startTimeSec > this.currentTimeSec + eps);
      target = next ?? anomalies[0];
    } else {
      const prevs = anomalies.filter((a) => a.startTimeSec < this.currentTimeSec - eps);
      target = prevs.length > 0 ? prevs[prevs.length - 1] : anomalies[anomalies.length - 1];
    }

    this.pause();
    this.seek(target.startTimeSec);
    this.setHighlight({
      jointName: target.jointName,
      reason: target.comment,
      timestampSec: target.startTimeSec,
      zoomWindowSec: 3.0,
    });
  }

  public setHighlight(event: HighlightEvent): void {
    this.activeHighlight = event;
    for (const fn of this.highlightSubscribers) {
      fn(event);
    }
  }

  public clearHighlight(): void {
    this.setHighlight({ jointName: null, reason: null, timestampSec: null });
  }

  private scheduleRaf(): void {
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame(this.onFrame);
  }

  private readonly onFrame = (nowMs: number): void => {
    this.rafId = null;
    if (!this.isPlaying || !this.buffer) return;

    const dtSec = Math.min(Math.max((nowMs - this.lastPerfMs) / 1000, 0), 0.1);
    this.lastPerfMs = nowMs;

    let nextTime = this.currentTimeSec + dtSec * this.playbackRate;
    if (nextTime >= this.buffer.endTimeSec) {
      if (this.loop) {
        nextTime = this.buffer.startTimeSec;
        this.lastHintIdx = 0;
      } else {
        this.currentTimeSec = this.buffer.endTimeSec;
        this.emitSample();
        this.pause();
        return;
      }
    }

    this.currentTimeSec = nextTime;
    this.emitSample();
    this.scheduleRaf();
  };

  private buildSample(): FrameSample {
    if (!this.buffer) {
      return {
        timeSec: 0,
        leftIndex: 0,
        frameIndex: 0,
        alpha: 0,
        durationSec: 0,
        obsJoints: this.obsScratch,
        actJoints: this.actScratch,
        isPlaying: this.isPlaying,
        playbackRate: this.playbackRate,
      };
    }

    const res = this.buffer.sampleInto(
      this.currentTimeSec,
      this.obsScratch,
      this.actScratch,
      this.lastHintIdx,
    );
    this.lastHintIdx = res.leftIndex;

    return {
      timeSec: res.clampedTimeSec,
      leftIndex: res.leftIndex,
      frameIndex: res.frameIndex,
      alpha: res.alpha,
      durationSec: this.buffer.payload.durationSec,
      obsJoints: this.obsScratch,
      actJoints: this.actScratch,
      isPlaying: this.isPlaying,
      playbackRate: this.playbackRate,
    };
  }

  private emitSample(): void {
    const sample = this.buildSample();
    for (const fn of this.tickSubscribers) {
      fn(sample);
    }
  }

  private emitMeta(): void {
    const meta = this.getMeta();
    for (const fn of this.metaSubscribers) {
      fn(meta);
    }
  }
}

export const masterClock = new MasterClock();
