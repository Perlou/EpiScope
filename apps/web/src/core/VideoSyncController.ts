import type { FrameSample } from './MasterClock';

interface ManagedVideo {
  cameraId: string;
  element: HTMLVideoElement;
  timeOffsetMs: number;
  seeking: boolean;
  pendingSeekTime: number | null;
  lastObservedDriftMs: number;
  rvfcHandle: number | null;
  onSeeked: () => void;
}

type RVFCVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

/**
 * Multi-camera HTMLVideoElement synchronization controller.
 * - Continuous playback: uses requestVideoFrameCallback + gentle playbackRate nudging
 *   (0.94x..1.06x) for 16-60ms drift and hard seek only above 60ms.
 * - Scrubbing: coalesces in-flight seeks to prevent decoder queue starvation.
 */
export class VideoSyncController {
  private readonly videos = new Map<string, ManagedVideo>();
  private lastMasterTimeSec = 0;
  private lastMasterPlaying = false;
  private lastMasterRate = 1.0;

  public register(cameraId: string, element: HTMLVideoElement, timeOffsetMs = 0): () => void {
    this.unregister(cameraId);

    const managed: ManagedVideo = {
      cameraId,
      element,
      timeOffsetMs,
      seeking: false,
      pendingSeekTime: null,
      lastObservedDriftMs: 0,
      rvfcHandle: null,
      onSeeked: () => {
        managed.seeking = false;
        if (managed.pendingSeekTime !== null) {
          const next = managed.pendingSeekTime;
          managed.pendingSeekTime = null;
          this.issueSeek(managed, next);
        }
      },
    };

    element.muted = true;
    element.playsInline = true;
    element.addEventListener('seeked', managed.onSeeked);
    this.videos.set(cameraId, managed);

    // Attach requestVideoFrameCallback loop if supported by browser
    const rvfcEl = element as RVFCVideo;
    if (typeof rvfcEl.requestVideoFrameCallback === 'function') {
      const onVideoFrame = (_now: number, meta: { mediaTime: number }) => {
        if (!this.videos.has(cameraId)) return;
        const target = Math.max(0, this.lastMasterTimeSec + managed.timeOffsetMs / 1000);
        managed.lastObservedDriftMs = (meta.mediaTime - target) * 1000;
        managed.rvfcHandle = rvfcEl.requestVideoFrameCallback!(onVideoFrame);
      };
      managed.rvfcHandle = rvfcEl.requestVideoFrameCallback(onVideoFrame);
    }

    return () => this.unregister(cameraId);
  }

  public setCameraOffset(cameraId: string, offsetMs: number): void {
    const v = this.videos.get(cameraId);
    if (v) v.timeOffsetMs = offsetMs;
  }

  public unregister(cameraId: string): void {
    const v = this.videos.get(cameraId);
    if (!v) return;
    v.element.removeEventListener('seeked', v.onSeeked);
    const rvfcEl = v.element as RVFCVideo;
    if (v.rvfcHandle !== null && typeof rvfcEl.cancelVideoFrameCallback === 'function') {
      rvfcEl.cancelVideoFrameCallback(v.rvfcHandle);
    }
    this.videos.delete(cameraId);
  }

  /**
   * Called at 60 FPS directly from MasterClock tick.
   */
  public syncTo(sample: FrameSample): void {
    this.lastMasterTimeSec = sample.timeSec;
    this.lastMasterPlaying = sample.isPlaying;
    this.lastMasterRate = sample.playbackRate;

    for (const v of this.videos.values()) {
      const el = v.element;
      if (el.readyState < 1) continue; // HAVE_METADATA required

      const duration = Number.isFinite(el.duration) ? el.duration : sample.durationSec;
      const targetTime = Math.min(
        Math.max(sample.timeSec + v.timeOffsetMs / 1000, 0),
        Math.max(duration - 0.001, 0),
      );

      const driftSec = el.currentTime - targetTime;
      const driftMs = driftSec * 1000;
      v.lastObservedDriftMs = driftMs;

      if (sample.isPlaying) {
        if (el.paused) {
          this.issueSeek(v, targetTime);
          el.playbackRate = sample.playbackRate;
          void el.play().catch(() => {
            // Autoplay might be blocked before user gesture; ignore silently
          });
          continue;
        }

        const absDriftMs = Math.abs(driftMs);
        if (absDriftMs > 60) {
          el.playbackRate = sample.playbackRate;
          this.issueSeek(v, targetTime);
        } else if (absDriftMs > 16) {
          // Smooth proportional rate nudge to converge within 2-3 frames
          const factor = Math.min(Math.max(1 - driftSec * 1.5, 0.94), 1.06);
          el.playbackRate = sample.playbackRate * factor;
        } else if (Math.abs(el.playbackRate - sample.playbackRate) > 0.005) {
          el.playbackRate = sample.playbackRate;
        }
      } else {
        if (!el.paused) {
          el.pause();
        }
        el.playbackRate = sample.playbackRate;
        if (Math.abs(driftMs) > 8) {
          this.issueSeek(v, targetTime);
        }
      }
    }
  }

  private issueSeek(v: ManagedVideo, targetTime: number): void {
    if (v.seeking) {
      v.pendingSeekTime = targetTime;
      return;
    }
    v.seeking = true;
    v.pendingSeekTime = null;
    try {
      v.element.currentTime = targetTime;
    } catch {
      v.seeking = false;
    }
  }

  public getMaxAbsDriftMs(): number {
    let max = 0;
    for (const v of this.videos.values()) {
      const a = Math.abs(v.lastObservedDriftMs);
      if (a > max) max = a;
    }
    return Number(max.toFixed(1));
  }

  public getCameraDriftMs(cameraId: string): number {
    const v = this.videos.get(cameraId);
    return v ? Number(v.lastObservedDriftMs.toFixed(1)) : 0;
  }

  public getState() {
    return {
      isPlaying: this.lastMasterPlaying,
      playbackRate: this.lastMasterRate,
      videoCount: this.videos.size,
    };
  }
}

export const videoSyncController = new VideoSyncController();
