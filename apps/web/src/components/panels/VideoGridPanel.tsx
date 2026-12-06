import { useEffect, useRef } from 'react';
import { Video } from 'lucide-react';
import { masterClock } from '@/core/MasterClock';
import { videoSyncController } from '@/core/VideoSyncController';
import { SyntheticCameraRenderer } from '@/mocks/SyntheticCameraRenderer';
import { useEpisodeStore } from '@/store/useEpisodeStore';
import { usePerfStore } from '@/store/usePerfStore';

const CAM_LABELS: Record<string, string> = {
  top: '顶视相机 (top)',
  wrist: '腕部相机 (wrist)',
};

export function VideoGridPanel() {
  const activeMeta = useEpisodeStore((s) => s.activeMeta);
  const bufferVersion = useEpisodeStore((s) => s.bufferVersion);
  const setVideoDrift = usePerfStore((s) => s.setVideoDrift);

  const topCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const wristCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRefs = useRef<Record<string, HTMLVideoElement | null>>({});

  const realVideoEntries = Object.entries(activeMeta?.videoUrls ?? {});
  const useRealVideos = realVideoEntries.length > 0;

  useEffect(() => {
    if (!useRealVideos) return;

    const cleanups: Array<() => void> = [];
    for (const [camId] of realVideoEntries) {
      const el = videoRefs.current[camId];
      if (el) {
        cleanups.push(videoSyncController.register(camId, el));
      }
    }

    const unsubTick = masterClock.subscribeTick((sample) => {
      videoSyncController.syncTo(sample);
    });

    const timer = window.setInterval(() => {
      setVideoDrift(videoSyncController.getMaxAbsDriftMs());
    }, 1000);

    return () => {
      window.clearInterval(timer);
      unsubTick();
      cleanups.forEach((fn) => fn());
    };
  }, [useRealVideos, bufferVersion, setVideoDrift]);

  useEffect(() => {
    if (useRealVideos) return;
    const topCanvas = topCanvasRef.current;
    const wristCanvas = wristCanvasRef.current;
    if (!topCanvas || !wristCanvas) return;

    const topRenderer = new SyntheticCameraRenderer(topCanvas, 'top');
    const wristRenderer = new SyntheticCameraRenderer(wristCanvas, 'wrist');

    const buffer = masterClock.getBuffer();
    if (buffer) {
      topRenderer.setAnomalies(buffer.payload.anomalies);
      wristRenderer.setAnomalies(buffer.payload.anomalies);
    }

    const unsubTick = masterClock.subscribeTick((sample) => {
      topRenderer.render(sample);
      wristRenderer.render(sample);
    });

    setVideoDrift(0.4);

    return () => {
      unsubTick();
    };
  }, [useRealVideos, bufferVersion, setVideoDrift]);

  return (
    <div className="h-full w-full bg-surface-900 flex flex-col overflow-hidden">
      <div className="px-2.5 py-1.5 bg-surface-850 border-b border-surface-700/80 flex items-center justify-between text-[11px]">
        <span className="flex items-center gap-1.5 font-medium text-zinc-300">
          <Video className="w-3.5 h-3.5 text-violet-400" />
          多视角同步画面
        </span>
        <span className="font-mono text-[10px] text-zinc-400">
          {useRealVideos ? 'HTTP Range 分片流' : '模拟时间码流'}
        </span>
      </div>

      <div className="flex-1 p-2 grid grid-cols-1 gap-2 min-h-0 overflow-y-auto">
        {useRealVideos ? (
          realVideoEntries.map(([camId, url]) => (
            <div
              key={camId}
              className="relative bg-black rounded border border-surface-700 overflow-hidden flex items-center justify-center"
            >
              <video
                ref={(el) => {
                  videoRefs.current[camId] = el;
                }}
                src={url}
                muted
                playsInline
                preload="auto"
                className="w-full h-full object-contain"
              />
              <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-surface-950/85 text-[10px] text-zinc-200 border border-surface-700">
                {CAM_LABELS[camId] ?? camId}
              </span>
            </div>
          ))
        ) : (
          <>
            <div className="relative rounded overflow-hidden border border-surface-700 bg-[#0b0d12] flex items-center justify-center">
              <canvas
                ref={topCanvasRef}
                width={420}
                height={220}
                className="w-full h-full object-contain"
              />
            </div>
            <div className="relative rounded overflow-hidden border border-surface-700 bg-[#0b0d12] flex items-center justify-center">
              <canvas
                ref={wristCanvasRef}
                width={420}
                height={220}
                className="w-full h-full object-contain"
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
