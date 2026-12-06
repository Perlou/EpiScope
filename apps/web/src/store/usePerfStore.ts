import { create } from 'zustand';

/**
 * Low-frequency (1Hz throttled) telemetry store for FPS, sync drift, heap MB, and API P95.
 */
interface PerfState {
  fps: number;
  fpsHistory: number[];
  drawCalls: number;
  maxVideoDriftMs: number;
  apiLatencies: number[];
  apiLatestMs: number;
  apiP95Ms: number;
  heapUsedMb: number | null;
  showPerfHud: boolean;

  setSceneMetrics: (fps: number, drawCalls: number) => void;
  setVideoDrift: (driftMs: number) => void;
  recordApiLatency: (ms: number) => void;
  togglePerfHud: () => void;
  setShowPerfHud: (show: boolean) => void;
}

type PerfWithMemory = Performance & {
  memory?: { usedJSHeapSize: number };
};

function readHeapMb(): number | null {
  if (typeof performance === 'undefined') return null;
  const mem = (performance as PerfWithMemory).memory;
  if (!mem || typeof mem.usedJSHeapSize !== 'number') return null;
  return Number((mem.usedJSHeapSize / (1024 * 1024)).toFixed(1));
}

function calcP95(samples: number[]): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(Math.floor(sorted.length * 0.95), sorted.length - 1);
  return sorted[idx];
}

export const usePerfStore = create<PerfState>((set) => ({
  fps: 60,
  fpsHistory: [60],
  drawCalls: 0,
  maxVideoDriftMs: 0,
  apiLatencies: [],
  apiLatestMs: 0,
  apiP95Ms: 0,
  heapUsedMb: null,
  showPerfHud: false,

  setSceneMetrics: (fps, drawCalls) =>
    set((s) => ({
      fps,
      drawCalls,
      fpsHistory: [...s.fpsHistory.slice(-23), fps],
      heapUsedMb: readHeapMb(),
    })),

  setVideoDrift: (maxVideoDriftMs) => set({ maxVideoDriftMs }),

  recordApiLatency: (ms) =>
    set((s) => {
      const next = [...s.apiLatencies.slice(-49), ms];
      return {
        apiLatencies: next,
        apiLatestMs: ms,
        apiP95Ms: calcP95(next),
      };
    }),

  togglePerfHud: () => set((s) => ({ showPerfHud: !s.showPerfHud })),
  setShowPerfHud: (showPerfHud) => set({ showPerfHud }),
}));
