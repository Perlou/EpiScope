import { create } from 'zustand';

/**
 * Low-frequency (1Hz throttled) telemetry store for FPS and sync drift badges.
 */
interface PerfState {
  fps: number;
  drawCalls: number;
  maxVideoDriftMs: number;
  setSceneMetrics: (fps: number, drawCalls: number) => void;
  setVideoDrift: (driftMs: number) => void;
}

export const usePerfStore = create<PerfState>((set) => ({
  fps: 60,
  drawCalls: 0,
  maxVideoDriftMs: 0,
  setSceneMetrics: (fps, drawCalls) => set({ fps, drawCalls }),
  setVideoDrift: (maxVideoDriftMs) => set({ maxVideoDriftMs }),
}));
