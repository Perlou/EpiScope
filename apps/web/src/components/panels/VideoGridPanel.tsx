import { useEffect, useRef, useState } from 'react';
import {
  Crosshair,
  Move,
  RotateCcw,
  SquareDashedMousePointer,
  Trash2,
  Video,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { masterClock } from '@/core/MasterClock';
import { videoSyncController } from '@/core/VideoSyncController';
import { SyntheticCameraRenderer } from '@/mocks/SyntheticCameraRenderer';
import { useAuthStore } from '@/store/useAuthStore';
import { useEpisodeStore } from '@/store/useEpisodeStore';
import { usePerfStore } from '@/store/usePerfStore';
import { subscribeLiveCameraFrame, useStudioStore } from '@/store/useStudioStore';
import type { AnomalyCategory } from '@/workers/types';

const CAM_LABELS: Record<string, string> = {
  top: '顶视相机 (top)',
  wrist: '腕部相机 (wrist)',
};

interface BBox2D {
  id: string;
  camera: string;
  label: string;
  category: AnomalyCategory;
  color: string;
  timestampSec: number;
  frameIndex: number;
  /** Normalized 0..1 coordinates */
  x: number;
  y: number;
  w: number;
  h: number;
}

const BBOX_PRESETS: Array<{ label: string; category: AnomalyCategory; color: string }> = [
  { label: '抓空 / 滑脱', category: 'grasp_failure', color: '#f43f5e' },
  { label: '碰撞 / 干涉风险', category: 'collision', color: '#f97316' },
  { label: '目标物体遮挡', category: 'sensor_glitch', color: '#eab308' },
  { label: '末端定位偏移', category: 'tracking_error', color: '#a855f7' },
];

export function VideoGridPanel() {
  const activeMeta = useEpisodeStore((s) => s.activeMeta);
  const bufferVersion = useEpisodeStore((s) => s.bufferVersion);
  const createHumanAnnotation = useEpisodeStore((s) => s.createHumanAnnotation);
  const setVideoDrift = usePerfStore((s) => s.setVideoDrift);
  const mode = useAuthStore((s) => s.mode);
  const user = useAuthStore((s) => s.user);

  const topCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const wristCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRefs = useRef<Record<string, HTMLVideoElement | null>>({});
  const liveImgRef = useRef<HTMLImageElement | null>(null);
  const liveLabelRef = useRef<HTMLSpanElement | null>(null);
  const liveBlobUrlRef = useRef<string | null>(null);
  const liveFrameCountRef = useRef<number>(0);

  const liveState = useStudioStore((s) => s.liveState);
  const [hasLiveImage, setHasLiveImage] = useState(false);

  // Interactive Zoom / Pan & 2D BBox Annotation state
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [annotateMode, setAnnotateMode] = useState(false);
  const [presetIdx, setPresetIdx] = useState(0);
  const [boxes, setBoxes] = useState<BBox2D[]>([]);
  const [draftBox, setDraftBox] = useState<{
    camera: string;
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
  const [savedTip, setSavedTip] = useState<string | null>(null);
  const panDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null,
  );

  const realVideoEntries = Object.entries(activeMeta?.videoUrls ?? {});
  const useRealVideos = realVideoEntries.length > 0;
  const canPersistQA =
    mode === 'api' && (user?.role === 'admin' || user?.role === 'reviewer');

  useEffect(() => {
    setBoxes([]);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [activeMeta?.episodeId]);

  useEffect(() => {
    if (liveState !== 'connected') {
      setHasLiveImage(false);
      liveFrameCountRef.current = 0;
      if (liveBlobUrlRef.current) {
        URL.revokeObjectURL(liveBlobUrlRef.current);
        liveBlobUrlRef.current = null;
      }
      return;
    }

    const unsubCam = subscribeLiveCameraFrame(({ topic, image }) => {
      const mime = image.format.toLowerCase().includes('png') ? 'image/png' : 'image/jpeg';
      const bytes = new Uint8Array(image.data.byteLength);
      bytes.set(image.data);
      const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      const prev = liveBlobUrlRef.current;
      liveBlobUrlRef.current = url;

      if (liveImgRef.current) {
        liveImgRef.current.src = url;
      }
      if (prev) {
        URL.revokeObjectURL(prev);
      }

      liveFrameCountRef.current += 1;
      if (liveLabelRef.current) {
        liveLabelRef.current.textContent = `LIVE CDR · ${topic} (#${liveFrameCountRef.current})`;
      }
      if (liveFrameCountRef.current === 1) {
        setHasLiveImage(true);
      }
    });

    return () => {
      unsubCam();
      if (liveBlobUrlRef.current) {
        URL.revokeObjectURL(liveBlobUrlRef.current);
        liveBlobUrlRef.current = null;
      }
    };
  }, [liveState]);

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

  const getRelativeCoord = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rx = Math.min(Math.max((e.clientX - rect.left) / Math.max(rect.width, 1), 0), 1);
    const ry = Math.min(Math.max((e.clientY - rect.top) / Math.max(rect.height, 1), 0), 1);
    return { rx, ry };
  };

  const handleViewportMouseDown = (camId: string, e: React.MouseEvent<HTMLDivElement>) => {
    if (annotateMode) {
      masterClock.pause();
      const { rx, ry } = getRelativeCoord(e);
      setDraftBox({ camera: camId, x0: rx, y0: ry, x1: rx, y1: ry });
    } else if (zoom > 1) {
      panDragRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        origX: pan.x,
        origY: pan.y,
      };
    }
  };

  const handleViewportMouseMove = (camId: string, e: React.MouseEvent<HTMLDivElement>) => {
    if (draftBox && draftBox.camera === camId) {
      const { rx, ry } = getRelativeCoord(e);
      setDraftBox((prev) => (prev ? { ...prev, x1: rx, y1: ry } : null));
    } else if (panDragRef.current) {
      const dx = e.clientX - panDragRef.current.startX;
      const dy = e.clientY - panDragRef.current.startY;
      setPan({ x: panDragRef.current.origX + dx, y: panDragRef.current.origY + dy });
    }
  };

  const handleViewportMouseUp = () => {
    panDragRef.current = null;
    if (!draftBox) return;

    const x = Math.min(draftBox.x0, draftBox.x1);
    const y = Math.min(draftBox.y0, draftBox.y1);
    const w = Math.abs(draftBox.x1 - draftBox.x0);
    const h = Math.abs(draftBox.y1 - draftBox.y0);
    const camId = draftBox.camera;
    setDraftBox(null);

    if (w < 0.025 || h < 0.025) return;

    const preset = BBOX_PRESETS[presetIdx] ?? BBOX_PRESETS[0];
    const tSec = masterClock.getCurrentTime();
    const fps = activeMeta?.fps ?? 30;
    const fIdx = Math.round(tSec * fps);

    const newBox: BBox2D = {
      id: `bbox-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      camera: camId,
      label: preset.label,
      category: preset.category,
      color: preset.color,
      timestampSec: Number(tSec.toFixed(3)),
      frameIndex: fIdx,
      x,
      y,
      w,
      h,
    };
    setBoxes((prev) => [...prev, newBox]);

    if (canPersistQA) {
      void createHumanAnnotation({
        startTimeSec: newBox.timestampSec,
        endTimeSec: Math.min(newBox.timestampSec + 0.5, activeMeta?.durationSec ?? newBox.timestampSec + 0.5),
        frameIndex: fIdx,
        category: preset.category,
        severity: preset.category === 'collision' || preset.category === 'grasp_failure' ? 'critical' : 'warning',
        jointName: null,
        comment: `[2D 视觉框选 | ${camId} | ${preset.label}] bbox=(${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)})`,
      }).then(() => {
        setSavedTip(`已写入质检标注：${preset.label} @ ${newBox.timestampSec.toFixed(2)}s`);
        window.setTimeout(() => setSavedTip(null), 3000);
      });
    } else {
      setSavedTip(`已绘制本地 2D 标注框：${preset.label} @ ${newBox.timestampSec.toFixed(2)}s`);
      window.setTimeout(() => setSavedTip(null), 2500);
    }
  };

  const renderCameraOverlay = (camId: string) => {
    const camBoxes = boxes.filter((b) => b.camera === camId);
    const activeDraft = draftBox && draftBox.camera === camId ? draftBox : null;
    const preset = BBOX_PRESETS[presetIdx] ?? BBOX_PRESETS[0];

    return (
      <div className="absolute inset-0 pointer-events-none">
        {camBoxes.map((b) => (
          <div
            key={b.id}
            style={{
              left: `${b.x * 100}%`,
              top: `${b.y * 100}%`,
              width: `${b.w * 100}%`,
              height: `${b.h * 100}%`,
              borderColor: b.color,
              backgroundColor: `${b.color}22`,
            }}
            className="absolute border-2 rounded-sm pointer-events-auto group"
          >
            <div
              style={{ backgroundColor: b.color }}
              className="absolute -top-5 left-0 px-1.5 py-0 rounded-t text-[10px] font-medium text-white whitespace-nowrap flex items-center gap-1"
            >
              <span>
                {b.label} ({b.timestampSec.toFixed(1)}s)
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setBoxes((prev) => prev.filter((item) => item.id !== b.id));
                }}
                className="opacity-80 hover:opacity-100"
                title="删除此 2D 标注框"
              >
                <Trash2 className="w-2.5 h-2.5" />
              </button>
            </div>
          </div>
        ))}

        {activeDraft && (
          <div
            style={{
              left: `${Math.min(activeDraft.x0, activeDraft.x1) * 100}%`,
              top: `${Math.min(activeDraft.y0, activeDraft.y1) * 100}%`,
              width: `${Math.abs(activeDraft.x1 - activeDraft.x0) * 100}%`,
              height: `${Math.abs(activeDraft.y1 - activeDraft.y0) * 100}%`,
              borderColor: preset.color,
              backgroundColor: `${preset.color}26`,
            }}
            className="absolute border-2 border-dashed rounded-sm"
          />
        )}
      </div>
    );
  };

  const camerasToRender: Array<{ id: string; url?: string }> = useRealVideos
    ? realVideoEntries.map(([id, url]) => ({ id, url }))
    : [{ id: 'top' }, { id: 'wrist' }];

  return (
    <div className="h-full w-full bg-surface-900 flex flex-col overflow-hidden">
      {/* Enhanced Interactive Camera Toolbar */}
      <div className="px-2.5 py-1.5 bg-surface-850 border-b border-surface-700/80 flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
        <div className="flex items-center gap-1.5">
          <Video className="w-3.5 h-3.5 text-violet-400" />
          <span className="font-medium text-zinc-200">多视角相机</span>
          <span className="font-mono text-[10px] text-zinc-400">
            ({hasLiveImage ? 'ROS 2 CDR LIVE' : useRealVideos ? 'Range 206' : '合成流'})
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {/* 2D BBox Annotation Toggle */}
          <button
            type="button"
            onClick={() => setAnnotateMode((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border transition-colors ${
              annotateMode
                ? 'bg-rose-500/20 border-rose-500/50 text-rose-200'
                : 'bg-surface-900 border-surface-700 text-zinc-300 hover:bg-surface-800'
            }`}
            title="开启后在视频画面拖拽绘制 2D 缺陷边界框并同步至质检标注"
          >
            <SquareDashedMousePointer className="w-3 h-3" />
            <span>{annotateMode ? '正在框选' : '2D 框选'}</span>
          </button>

          {annotateMode && (
            <select
              value={presetIdx}
              onChange={(e) => setPresetIdx(Number(e.target.value))}
              className="rounded bg-surface-900 border border-surface-700 px-1.5 py-0.5 text-[10.5px] text-zinc-200"
            >
              {BBOX_PRESETS.map((p, i) => (
                <option key={p.label} value={i}>
                  {p.label}
                </option>
              ))}
            </select>
          )}

          {/* Zoom / Pan Controls */}
          <div className="inline-flex items-center rounded border border-surface-700 bg-surface-900 overflow-hidden">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))))}
              className="p-1 hover:bg-surface-800 text-zinc-300"
              title="缩小画面"
            >
              <ZoomOut className="w-3 h-3" />
            </button>
            <span className="px-1.5 font-mono text-[10px] text-zinc-200">{zoom.toFixed(1)}x</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(4, Number((z + 0.5).toFixed(1))))}
              className="p-1 hover:bg-surface-800 text-zinc-300"
              title="放大画面"
            >
              <ZoomIn className="w-3 h-3" />
            </button>
            {zoom > 1 && (
              <button
                type="button"
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
                className="p-1 border-l border-surface-700 hover:bg-surface-800 text-zinc-300"
                title="重置缩放与平移"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
      </div>

      {savedTip && (
        <div className="px-2.5 py-1 bg-emerald-500/15 border-b border-emerald-500/35 text-[11px] text-emerald-300 flex items-center gap-1.5">
          <Crosshair className="w-3 h-3 shrink-0" />
          <span>{savedTip}</span>
        </div>
      )}

      <div
        className="flex-1 p-2 grid grid-cols-1 gap-2 min-h-0 overflow-y-auto"
        onMouseUp={handleViewportMouseUp}
        onMouseLeave={handleViewportMouseUp}
      >
        {liveState === 'connected' && (
          <div
            className={`relative rounded border border-emerald-500/50 bg-black overflow-hidden flex items-center justify-center select-none ${
              hasLiveImage ? 'min-h-[170px]' : 'hidden'
            }`}
          >
            <img
              ref={liveImgRef}
              alt="ROS 2 Live CompressedImage"
              className="w-full h-full object-contain pointer-events-none"
            />
            <span
              ref={liveLabelRef}
              className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-emerald-950/90 text-[10px] font-mono text-emerald-300 border border-emerald-500/40 pointer-events-none"
            >
              LIVE CDR · /camera/top/image_raw/compressed
            </span>
          </div>
        )}

        {camerasToRender.map((cam) => (
          <div
            key={cam.id}
            onMouseDown={(e) => handleViewportMouseDown(cam.id, e)}
            onMouseMove={(e) => handleViewportMouseMove(cam.id, e)}
            onWheel={(e) => {
              if (e.ctrlKey || e.metaKey) {
                e.preventDefault();
                setZoom((z) =>
                  Math.min(4, Math.max(1, Number((z + (e.deltaY < 0 ? 0.25 : -0.25)).toFixed(2)))),
                );
              }
            }}
            className={`relative rounded border border-surface-700 bg-black overflow-hidden flex items-center justify-center select-none ${
              annotateMode ? 'cursor-crosshair' : zoom > 1 ? 'cursor-grab' : 'cursor-default'
            }`}
          >
            <div
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: 'center center',
              }}
              className="relative w-full h-full flex items-center justify-center transition-transform duration-75"
            >
              {cam.url ? (
                <video
                  ref={(el) => {
                    videoRefs.current[cam.id] = el;
                  }}
                  src={cam.url}
                  muted
                  playsInline
                  preload="auto"
                  className="w-full h-full object-contain pointer-events-none"
                />
              ) : (
                <canvas
                  ref={cam.id === 'top' ? topCanvasRef : wristCanvasRef}
                  width={420}
                  height={220}
                  className="w-full h-full object-contain pointer-events-none"
                />
              )}
              {renderCameraOverlay(cam.id)}
            </div>

            <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-surface-950/90 text-[10px] text-zinc-200 border border-surface-700 pointer-events-none">
              {CAM_LABELS[cam.id] ?? cam.id}
            </span>

            {zoom > 1 && !annotateMode && (
              <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-surface-950/85 text-[10px] text-zinc-300 border border-surface-700 inline-flex items-center gap-1 pointer-events-none">
                <Move className="w-2.5 h-2.5" /> 拖拽平移
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
