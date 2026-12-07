import { useEffect, useRef, useState } from 'react';
import { Boxes, Eye, EyeOff, GitFork, Radio, RotateCcw, Sparkles } from 'lucide-react';
import { masterClock, type HighlightEvent } from '@/core/MasterClock';
import type { PointCloudColorMode } from '@/core/PointCloudLayer';
import { SceneEngine, type CameraPreset } from '@/core/SceneEngine';
import { useEpisodeStore } from '@/store/useEpisodeStore';
import { usePerfStore } from '@/store/usePerfStore';
import {
  subscribeLiveJointPose,
  subscribeLivePointCloud,
  useStudioStore,
} from '@/store/useStudioStore';
import { useThemeStore } from '@/store/useThemeStore';

const PRESETS: Array<{ id: CameraPreset; label: string }> = [
  { id: 'isometric', label: '等轴' },
  { id: 'front', label: '正视' },
  { id: 'side', label: '侧视' },
  { id: 'top', label: '俯视' },
];

const PC_MODES: Array<{ id: PointCloudColorMode; label: string }> = [
  { id: 'height', label: '高度' },
  { id: 'distance', label: '距离' },
  { id: 'rgb', label: 'RGB' },
];

export function Viewport3DPanel() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<SceneEngine | null>(null);

  const activeMeta = useEpisodeStore((s) => s.activeMeta);
  const bufferVersion = useEpisodeStore((s) => s.bufferVersion);
  const showEefTrail = useEpisodeStore((s) => s.showEefTrail);
  const setShowEefTrail = useEpisodeStore((s) => s.setShowEefTrail);
  const setSceneMetrics = usePerfStore((s) => s.setSceneMetrics);

  const showPointCloud = useStudioStore((s) => s.showPointCloud);
  const setShowPointCloud = useStudioStore((s) => s.setShowPointCloud);
  const pointCloudColorMode = useStudioStore((s) => s.pointCloudColorMode);
  const setPointCloudColorMode = useStudioStore((s) => s.setPointCloudColorMode);
  const decodedPointCloud = useStudioStore((s) => s.decodedPointCloud);
  const showTfTree = useStudioStore((s) => s.showTfTree);
  const setShowTfTree = useStudioStore((s) => s.setShowTfTree);
  const localMeshUrls = useStudioStore((s) => s.localMeshUrls);
  const liveState = useStudioStore((s) => s.liveState);
  const liveInfo = useStudioStore((s) => s.liveInfo);
  const theme = useThemeStore((s) => s.theme);

  const [highlight, setHighlight] = useState<HighlightEvent>({
    jointName: null,
    reason: null,
    timestampSec: null,
  });
  const [urdfStatus, setUrdfStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [robotOverride, setRobotOverride] = useState<'' | 'panda' | 'aloha'>('');

  // Auto-reset manual robot override when switching episodes so ALOHA/Franka always auto-match
  useEffect(() => {
    setRobotOverride('');
  }, [activeMeta?.episodeId]);

  const detectedRobotLabel =
    activeMeta?.urdfUrl?.includes('aloha') ||
    activeMeta?.robotType?.toLowerCase().includes('aloha') ||
    (activeMeta?.jointNames?.length ?? 0) >= 12
      ? 'ALOHA 14-DoF'
      : 'Franka 7-DOF';

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const engine = new SceneEngine(el, ({ fps, drawCalls }) => {
      setSceneMetrics(fps, drawCalls);
    });
    engine.setTheme(useThemeStore.getState().theme);
    engineRef.current = engine;

    const unsubTick = masterClock.subscribeTick((sample) => {
      engine.applyPoseAndSyncTf(sample.obsJoints);
    });

    const unsubLive = subscribeLiveJointPose((joints) => {
      engine.applyPoseAndSyncTf(joints);
    });

    const unsubLivePc = subscribeLivePointCloud((pc) => {
      engine.pointCloud.setPointCloud(pc.xyz, pc.rgb);
      engine.pointCloud.setVisible(true);
    });

    const unsubHighlight = masterClock.subscribeHighlight((ev) => {
      engine.rig.highlightJoint(ev.jointName);
      setHighlight(ev);
    });

    return () => {
      unsubTick();
      unsubLive();
      unsubLivePc();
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

    const urdfOverrideUrl =
      robotOverride === 'panda'
        ? '/robots/panda/panda_primitive.urdf'
        : robotOverride === 'aloha'
          ? '/robots/aloha/aloha_bimanual.urdf'
          : undefined;

    engine
      .loadEpisodeRobot(buffer, localMeshUrls, urdfOverrideUrl)
      .then(() => {
        if (cancelled) return;
        engine.rig.setTrailVisible(useEpisodeStore.getState().showEefTrail);
        engine.tfTree.setVisible(useStudioStore.getState().showTfTree);
        engine.pointCloud.setVisible(useStudioStore.getState().showPointCloud);
        masterClock.seek(masterClock.getCurrentTime());
        setUrdfStatus('ready');
      })
      .catch(() => {
        if (!cancelled) setUrdfStatus('error');
      });

    return () => {
      cancelled = true;
    };
  }, [bufferVersion, localMeshUrls, robotOverride]);

  useEffect(() => {
    engineRef.current?.rig.setTrailVisible(showEefTrail);
  }, [showEefTrail]);

  useEffect(() => {
    engineRef.current?.pointCloud.setVisible(showPointCloud);
  }, [showPointCloud]);

  useEffect(() => {
    engineRef.current?.pointCloud.setColorMode(pointCloudColorMode);
  }, [pointCloudColorMode]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (decodedPointCloud && decodedPointCloud.pointCount > 0) {
      engine.pointCloud.setPointCloud(decodedPointCloud.xyz, decodedPointCloud.rgb);
    }
  }, [decodedPointCloud]);

  useEffect(() => {
    engineRef.current?.tfTree.setVisible(showTfTree);
  }, [showTfTree]);

  useEffect(() => {
    engineRef.current?.setTheme(theme);
  }, [theme]);

  return (
    <div className="relative h-full w-full bg-surface-950 overflow-hidden">
      <div ref={containerRef} className="h-full w-full" />

      {/* Top-left floating Foxglove/Rerun precision HUD pill */}
      <div className="absolute top-2.5 left-2.5 right-2.5 flex flex-wrap items-center justify-between gap-1.5 pointer-events-none">
        <div className="pointer-events-auto flex flex-wrap items-center gap-1 bg-surface-900/85 backdrop-blur-md border border-surface-700 rounded px-2 py-1 text-[11px] shadow-lg shadow-black/40">
          <select
            value={robotOverride}
            onChange={(e) => setRobotOverride(e.target.value as '' | 'panda' | 'aloha')}
            title="切换内置 3D 机器人运动学 URDF 模型"
            className="bg-surface-850 border border-surface-700 rounded px-1.5 py-0.5 text-[10.5px] text-zinc-200 focus:outline-none focus:border-violet-500"
          >
            <option value="">自动 · {detectedRobotLabel}</option>
            <option value="panda">Franka Panda 7-DOF</option>
            <option value="aloha">ALOHA 14-DoF 双臂</option>
          </select>
          <div className="flex items-center gap-0.5 pl-0.5 pr-1 border-r border-surface-700">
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
            title="显示/隐藏末端执行器 3D 轨迹"
            className={`flex items-center gap-1 px-1.5 py-0.5 rounded border transition-colors ${
              showEefTrail
                ? 'bg-violet-500/15 text-violet-200 border-violet-500/40'
                : 'bg-surface-850 text-zinc-400 border-surface-700 hover:text-zinc-200'
            }`}
          >
            {showEefTrail ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
            <span>轨迹</span>
          </button>

          <button
            type="button"
            onClick={() => setShowTfTree(!showTfTree)}
            title="显示/隐藏 ROS TF 坐标系树与连杆骨骼"
            className={`flex items-center gap-1 px-1.5 py-0.5 rounded border transition-colors ${
              showTfTree
                ? 'bg-amber-500/15 text-amber-200 border-amber-500/40'
                : 'bg-surface-850 text-zinc-400 border-surface-700 hover:text-zinc-200'
            }`}
          >
            <GitFork className="w-3 h-3" />
            <span>TF 树</span>
          </button>

          <button
            type="button"
            onClick={() => setShowPointCloud(!showPointCloud)}
            title="显示/隐藏 PointCloud2 3D 深度点云图层"
            className={`flex items-center gap-1 px-1.5 py-0.5 rounded border transition-colors ${
              showPointCloud
                ? 'bg-emerald-500/15 text-emerald-200 border-emerald-500/40'
                : 'bg-surface-850 text-zinc-400 border-surface-700 hover:text-zinc-200'
            }`}
          >
            <Boxes className="w-3 h-3" />
            <span>点云</span>
          </button>

          {showPointCloud && (
            <div className="flex items-center bg-surface-950 rounded border border-surface-700 p-0.5 text-[10px]">
              {PC_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setPointCloudColorMode(m.id)}
                  className={`px-1.5 py-0 rounded ${
                    pointCloudColorMode === m.id
                      ? 'bg-emerald-500/25 text-emerald-200'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {(liveState === 'connected' || liveState === 'simulated') && (
          <div className="pointer-events-auto flex items-center gap-1.5 px-2 py-1 rounded bg-emerald-500/15 backdrop-blur border border-emerald-500/45 text-[10.5px] font-mono text-emerald-200">
            <Radio className="w-3 h-3 text-emerald-400 animate-pulse" />
            <span>实时流：{liveInfo || 'LIVE'}</span>
          </div>
        )}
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
          URDF 模型加载失败，请检查文件格式或重新拖入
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
