import type { SoAEpisodePayload } from '@/workers/types';

export interface SampleResult {
  leftIndex: number;
  alpha: number;
  frameIndex: number;
  clampedTimeSec: number;
}

/**
 * Zero-copy Structure-of-Arrays (SoA) container for an episode.
 * Supports O(1) sequential probe + O(log N) binary search with linear interpolation (Lerp).
 */
export class TimelineBuffer {
  public readonly payload: SoAEpisodePayload;
  private readonly timestamps: Float64Array;
  private readonly frameIndices: Int32Array;
  private readonly obsState: Float32Array;
  private readonly action: Float32Array;
  public readonly numFrames: number;
  public readonly numJoints: number;
  public readonly startTimeSec: number;
  public readonly endTimeSec: number;

  constructor(payload: SoAEpisodePayload) {
    this.payload = payload;
    this.timestamps = payload.timestamps;
    this.frameIndices = payload.frameIndices;
    this.obsState = payload.obsState;
    this.action = payload.action;
    this.numFrames = payload.numFrames;
    this.numJoints = payload.numJoints;
    this.startTimeSec = this.numFrames > 0 ? this.timestamps[0] : 0;
    this.endTimeSec = this.numFrames > 0 ? this.timestamps[this.numFrames - 1] : 0;
  }

  public getTimestamps(): Float64Array {
    return this.timestamps;
  }

  /** Zero-copy view for joint j observation.state (directly usable by uPlot) */
  public getObsChannel(jointIndex: number): Float32Array {
    const start = jointIndex * this.numFrames;
    return this.obsState.subarray(start, start + this.numFrames);
  }

  /** Zero-copy view for joint j action (directly usable by uPlot) */
  public getActionChannel(jointIndex: number): Float32Array {
    const start = jointIndex * this.numFrames;
    return this.action.subarray(start, start + this.numFrames);
  }

  /** Computes |action - obsState| channel on demand for error visualization */
  public computeTrackingErrorChannel(jointIndex: number): Float32Array {
    const obs = this.getObsChannel(jointIndex);
    const act = this.getActionChannel(jointIndex);
    const err = new Float32Array(this.numFrames);
    for (let i = 0; i < this.numFrames; i++) {
      err[i] = Math.abs(act[i] - obs[i]);
    }
    return err;
  }

  /**
   * Binary search for greatest index i such that timestamps[i] <= t.
   * Uses O(1) sequential hint probe first to optimize 60 FPS continuous playback.
   */
  public findLeftIndex(timeSec: number, hintIdx = 0): number {
    const n = this.numFrames;
    if (n <= 1) return 0;
    const ts = this.timestamps;

    if (timeSec <= ts[0]) return 0;
    if (timeSec >= ts[n - 1]) return n - 1;

    // Fast path: check cached hint index and its immediate successor
    if (hintIdx >= 0 && hintIdx < n - 1) {
      if (ts[hintIdx] <= timeSec && timeSec < ts[hintIdx + 1]) {
        return hintIdx;
      }
      if (hintIdx + 2 < n && ts[hintIdx + 1] <= timeSec && timeSec < ts[hintIdx + 2]) {
        return hintIdx + 1;
      }
    }

    // Standard binary search O(log N)
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (ts[mid] <= timeSec) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return lo;
  }

  /**
   * Interpolate all joints into caller-owned scratch Float32Arrays (zero per-frame allocation).
   */
  public sampleInto(
    timeSec: number,
    outObs: Float32Array,
    outAct: Float32Array,
    hintIdx = 0,
  ): SampleResult {
    const n = this.numFrames;
    const jCount = this.numJoints;
    if (n === 0) {
      return { leftIndex: 0, alpha: 0, frameIndex: 0, clampedTimeSec: 0 };
    }

    const clamped = Math.min(Math.max(timeSec, this.startTimeSec), this.endTimeSec);
    const leftIdx = this.findLeftIndex(clamped, hintIdx);
    const rightIdx = Math.min(leftIdx + 1, n - 1);

    let alpha = 0;
    if (rightIdx > leftIdx) {
      const dt = this.timestamps[rightIdx] - this.timestamps[leftIdx];
      alpha = dt > 1e-9 ? (clamped - this.timestamps[leftIdx]) / dt : 0;
    }

    for (let j = 0; j < jCount; j++) {
      const base = j * n;
      const o0 = this.obsState[base + leftIdx];
      const o1 = this.obsState[base + rightIdx];
      outObs[j] = o0 + alpha * (o1 - o0);

      const a0 = this.action[base + leftIdx];
      const a1 = this.action[base + rightIdx];
      outAct[j] = a0 + alpha * (a1 - a0);
    }

    return {
      leftIndex: leftIdx,
      alpha,
      frameIndex: this.frameIndices[leftIdx],
      clampedTimeSec: clamped,
    };
  }
}

/**
 * LRU Episode Buffer Cache capping in-memory SoA buffers to prevent browser OOM.
 */
export class EpisodeBufferLRU {
  private readonly maxEntries: number;
  private readonly cache = new Map<string, TimelineBuffer>();

  constructor(maxEntries = 2) {
    this.maxEntries = maxEntries;
  }

  public get(episodeId: string): TimelineBuffer | undefined {
    const found = this.cache.get(episodeId);
    if (!found) return undefined;
    // Refresh LRU order
    this.cache.delete(episodeId);
    this.cache.set(episodeId, found);
    return found;
  }

  public set(episodeId: string, buffer: TimelineBuffer): void {
    if (this.cache.has(episodeId)) {
      this.cache.delete(episodeId);
    }
    this.cache.set(episodeId, buffer);
    if (this.cache.size > this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
  }

  public clear(): void {
    this.cache.clear();
  }
}
