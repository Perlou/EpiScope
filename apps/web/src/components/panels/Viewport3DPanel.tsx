import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, RotateCcw, Sparkles } from 'lucide-react';
import { masterClock, type HighlightEvent } from '@/core/MasterClock';
import { SceneEngine, type CameraPreset } from '@/core/SceneEngine';
import { useEpisodeStore } from '@/store/useEpisodeStore';
import { usePerfStore } from '@/store/usePerfStore';

const PRESETS: Array<{ id: CameraPreset; label: string }> = [
  { id: 'isometric', label: '等轴' },
  { id: 'front', label: '正视' },
  { id: 'side', label: '侧视' },
  { id: 'top', label: '俯视' },
];

export function Viewport3DPanel() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<SceneEngine | null>(null);

  const bufferVersion = useEpisodeStore((s) => s.bufferVersion);
  const showEefTrail = useEpisodeStore((s) => s.showEefTrail);
  const setShowEefTrail = useEpisodeStore((s) => s.setShowEefTrail);
  const setSceneMetrics = usePerfStore((s) => s.setSceneMetrics);

  const [highlight, setHighlight] = useState<HighlightEvent>({
    jointName: null,
    reason: null,
    timestampSec: null,
  });
  const [urdfStatus, setUrdfStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const engine = new SceneEngine(el, ({ fps, drawCalls }) => {
      setSceneMetrics(fps, drawCalls);
    });
    engineRef.current = engine;

    const unsubTick = masterClock.subscribeTick((sample) => {
      engine.rig.applyJointAngles(sample.obsJoints);
    });

    const unsubHighlight = masterClock.subscribeHighlight((ev) => {
      engine.rig.highlightJoint(ev.jointName);
      setHighlight(ev);
    });

    return () => {
      unsubTick();
      unsubHighlight();
      engine.dispose();
      engineRef.current = null;
    };
  }, [setSceneMetrics]);

  useEffect(() => {
    const engine = engineRef.current;
    const buffer = masterClock.getBuffer();
    if (!engine || !buffer) return;

    let cancelled = false;
    setUrdfStatus('loading');

    engine
      .loadEpisodeRobot(buffer)
      .then(() => {
        if (cancelled) return;
        engine.rig.setTrailVisible(useEpisodeStore.getState().showEefTrail);
        masterClock.seek(masterClock.getCurrentTime());
        setUrdfStatus('ready');
      })
      .catch(() => {
        if (!cancelled) setUrdfStatus('error');
      });

    return () => {
      cancelled = true;
    };
  }, [bufferVersion]);

  useEffect(() => {
    engineRef.current?.rig.setTrailVisible(showEefTrail);
  }, [showEefTrail]);

  return (
    <div className="relative h-full w-full bg-[#0b0d12] overflow-hidden">
      <div ref={containerRef} className="h-full w-full" />

      {/* Top-left floating Foxglove/Rerun precision HUD pill */}
      <div className="absolute top-2.5 left-2.5 flex items-center gap-1 bg-surface-900/85 backdrop-blur-md border border-surface-700 rounded px-2 py-1 text-[11px] shadow-lg shadow-black/40">
        <span className="font-mono text-[10px] text-violet-300 pr-2 border-r border-surface-700">
          Z-up → Y-up (-π/2)
        </span>
        <div className="flex items-center gap-0.5 pl-0.5">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => engineRef.current?.setCameraPreset(p.id)}
              className="px-1.5 py-0.5 rounded text-zinc-300 hover:bg-surface-700 hover:text-white transition-colors"
            >
              {p.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setShowEefTrail(!showEefTrail)}
          title="显示或隐藏机械臂末端 3D 运动轨迹"
          className={`ml-1 flex items-center gap-1 px-1.5 py-0.5 rounded border transition-colors ${
            showEefTrail
              ? 'bg-violet-500/15 text-violet-200 border-violet-500/40'
              : 'bg-surface-850 text-zinc-400 border-surface-700 hover:text-zinc-200'
          }`}
        >
          {showEefTrail ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
          <span>末端轨迹</span>
        </button>
      </div>

      {/* Loading / Error overlay */}
      {urdfStatus === 'loading' && (
        <div className="absolute inset-0 flex items-center justify-center bg-surface-950/60 pointer-events-none">
          <div className="px-3 py-1.5 rounded bg-surface-900 border border-surface-700 text-xs text-violet-300">
            正在加载 URDF 运动学模型...
          </div>
        </div>
      )}
      {urdfStatus === 'error' && (
        <div className="absolute top-12 left-2.5 px-2.5 py-1.5 rounded bg-rose-500/20 border border-rose-500/40 text-xs text-rose-200">
          URDF 模型加载失败，请检查 /robots/panda/panda_primitive.urdf
        </div>
      )}

      {/* Highlighted Joint Banner */}
      {highlight.reason && (
        <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2 bg-surface-900/90 backdrop-blur-md border border-orange-500/50 rounded px-3 py-1.5 text-xs shadow-lg shadow-black/50">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-3.5 h-3.5 text-orange-400 shrink-0" />
            <span className="text-orange-100 truncate">
              {highlight.jointName ? (
                <span className="font-mono text-orange-300 mr-1.5">[{highlight.jointName}]</span>
              ) : null}
              {highlight.reason}
            </span>
          </div>
          <button
            type="button"
            onClick={() => masterClock.clearHighlight()}
            className="flex items-center gap-1 text-[11px] text-zinc-200 hover:text-white px-2 py-0.5 rounded bg-surface-800 border border-surface-600 shrink-0 transition-colors"
          >
            <RotateCcw className="w-3 h-3" /> 清除高亮
          </button>
        </div>
      )}
    </div>
  );
}
