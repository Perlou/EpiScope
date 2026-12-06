import { useEffect, useRef } from 'react';
import { Activity, Maximize2 } from 'lucide-react';
import { masterClock } from '@/core/MasterClock';
import { PlotController } from '@/core/PlotController';
import { useEpisodeStore } from '@/store/useEpisodeStore';

export function JointCurvePanel() {
  const plotContainerRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<PlotController | null>(null);

  const activeMeta = useEpisodeStore((s) => s.activeMeta);
  const bufferVersion = useEpisodeStore((s) => s.bufferVersion);
  const selectedJointIndices = useEpisodeStore((s) => s.selectedJointIndices);
  const showAction = useEpisodeStore((s) => s.showAction);
  const showErrorMode = useEpisodeStore((s) => s.showErrorMode);
  const toggleJointSelection = useEpisodeStore((s) => s.toggleJointSelection);
  const setSelectedJointIndices = useEpisodeStore((s) => s.setSelectedJointIndices);
  const setShowAction = useEpisodeStore((s) => s.setShowAction);
  const setShowErrorMode = useEpisodeStore((s) => s.setShowErrorMode);

  useEffect(() => {
    const el = plotContainerRef.current;
    if (!el) return;

    const controller = new PlotController(el, (t) => {
      masterClock.seek(t);
    });
    controllerRef.current = controller;

    const unsubTick = masterClock.subscribeTick((sample) => {
      controller.setCursorTime(sample.timeSec);
    });

    const unsubHighlight = masterClock.subscribeHighlight((ev) => {
      const buf = masterClock.getBuffer();
      if (buf && ev.jointName) {
        const idx = buf.payload.jointNames.indexOf(ev.jointName);
        if (idx >= 0) {
          const cur = useEpisodeStore.getState().selectedJointIndices;
          if (!cur.includes(idx)) {
            setSelectedJointIndices([...cur, idx].sort((a, b) => a - b));
          }
        }
      }
      controller.updateConfig({ highlightedJointName: ev.jointName });
      if (ev.timestampSec !== null) {
        controller.focusWindow(ev.timestampSec, ev.zoomWindowSec ?? 3.0);
      }
    });

    return () => {
      unsubTick();
      unsubHighlight();
      controller.dispose();
      controllerRef.current = null;
    };
  }, [setSelectedJointIndices]);

  useEffect(() => {
    const controller = controllerRef.current;
    const buffer = masterClock.getBuffer();
    if (!controller || !buffer) return;
    controller.setEpisode(buffer, buffer.payload.anomalies);
  }, [bufferVersion]);

  useEffect(() => {
    controllerRef.current?.updateConfig({
      selectedJointIndices,
      showAction,
      showErrorMode,
    });
  }, [selectedJointIndices, showAction, showErrorMode]);

  const jointNames = activeMeta?.jointNames ?? [];

  return (
    <div className="h-full w-full flex flex-col bg-[#0d0f13] overflow-hidden">
      {/* Foxglove/Rerun precision plot toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 border-b border-surface-700/80 bg-surface-850 text-[11px]">
        <div className="flex items-center gap-1 flex-wrap">
          <span className="flex items-center gap-1 text-zinc-400 font-medium mr-1">
            <Activity className="w-3.5 h-3.5 text-violet-400" />
            关节通道：
          </span>
          {jointNames.map((name, idx) => {
            const selected = selectedJointIndices.includes(idx);
            const shortName = name
              .replace('panda_joint', 'J')
              .replace('panda_finger_joint1', '夹爪');
            return (
              <button
                key={name}
                type="button"
                onClick={() => toggleJointSelection(idx)}
                className={`px-1.5 py-0.5 rounded font-mono text-[10px] border transition-colors ${
                  selected
                    ? 'bg-violet-500/20 text-violet-200 border-violet-500/50'
                    : 'bg-surface-900 text-zinc-400 border-surface-700 hover:text-zinc-200'
                }`}
              >
                {shortName}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowAction(!showAction)}
            disabled={showErrorMode}
            className={`px-2 py-0.5 rounded text-[10.5px] border transition-colors ${
              showAction && !showErrorMode
                ? 'bg-sky-500/15 text-sky-200 border-sky-500/40'
                : 'bg-surface-900 text-zinc-400 border-surface-700 hover:text-zinc-200'
            }`}
          >
            叠加指令 action（虚线）
          </button>
          <button
            type="button"
            onClick={() => setShowErrorMode(!showErrorMode)}
            className={`px-2 py-0.5 rounded text-[10.5px] border transition-colors ${
              showErrorMode
                ? 'bg-amber-500/15 text-amber-200 border-amber-500/40'
                : 'bg-surface-900 text-zinc-400 border-surface-700 hover:text-zinc-200'
            }`}
          >
            跟踪误差 |action - state|
          </button>
          <button
            type="button"
            onClick={() => controllerRef.current?.resetZoom()}
            className="flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] bg-surface-900 text-zinc-300 border border-surface-700 hover:bg-surface-800 transition-colors"
          >
            <Maximize2 className="w-3 h-3" /> 重置缩放
          </button>
        </div>
      </div>

      {/* uPlot Mount Container */}
      <div ref={plotContainerRef} className="flex-1 min-h-0 w-full px-1.5 pt-1 relative" />
    </div>
  );
}
