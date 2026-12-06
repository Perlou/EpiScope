import { masterClock } from '@/core/MasterClock';

export interface SeekViewportPayload {
  episode_id?: string | null;
  episode_code?: string | null;
  timestamp: number;
  highlight_joint?: string | null;
  pause?: boolean;
  zoom_window_sec?: number;
  reason?: string;
}

export interface ClientActionEnvelope {
  trace_id?: string;
  action: string;
  payload: SeekViewportPayload;
}

export interface DispatchDependencies {
  getActiveEpisodeId: () => string | null;
  loadEpisodeById: (episodeId: string) => Promise<void>;
}

/**
 * Strict whitelisted dispatcher for SSE `client_action` events from EpiCopilot.
 * ARCHITECTURAL RED LINE: Directly drives MasterClock.seek() + UrdfRig + PlotController
 * without routing high-frequency playback state through React.
 */
export async function dispatchAgentClientAction(
  envelope: ClientActionEnvelope,
  deps?: DispatchDependencies,
): Promise<boolean> {
  if (envelope.action !== 'seek_viewport') {
    return false;
  }

  const p = envelope.payload;
  if (typeof p?.timestamp !== 'number' || !Number.isFinite(p.timestamp)) {
    return false;
  }

  // Switch active episode first if the action targets another episode
  if (p.episode_id && deps) {
    const activeId = deps.getActiveEpisodeId();
    if (activeId !== p.episode_id) {
      await deps.loadEpisodeById(p.episode_id);
    }
  }

  if (p.pause !== false) {
    masterClock.pause();
  }

  masterClock.seek(p.timestamp);
  masterClock.setHighlight({
    jointName: p.highlight_joint ?? null,
    reason:
      p.reason ||
      `EpiCopilot 已定位至 ${p.timestamp.toFixed(2)}s` +
        (p.highlight_joint ? `（高亮 ${p.highlight_joint}）` : ''),
    timestampSec: p.timestamp,
    zoomWindowSec: p.zoom_window_sec ?? 3.0,
  });

  return true;
}
