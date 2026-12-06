import { useEffect, useRef, useState } from 'react';
import { Activity, FunctionSquare, Maximize2, Plus, X } from 'lucide-react';
import { evaluatePlotExpression } from '@/core/ExpressionEngine';
import { masterClock } from '@/core/MasterClock';
import { PlotController } from '@/core/PlotController';
import { useEpisodeStore } from '@/store/useEpisodeStore';
import { useStudioStore } from '@/store/useStudioStore';
import { useThemeStore } from '@/store/useThemeStore';

const EXPR_PRESETS = ['vel(obs[2])', 'act[4] - obs[4]', 'abs(act[2] - obs[2])'];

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

  const customExpressions = useStudioStore((s) => s.customExpressions);
  const addCustomExpression = useStudioStore((s) => s.addCustomExpression);
  const removeCustomExpression = useStudioStore((s) => s.removeCustomExpression);
  const theme = useThemeStore((s) => s.theme);

  const [exprInput, setExprInput] = useState('');
  const [exprError, setExprError] = useState<string | null>(null);

  useEffect(() => {
    const el = plotContainerRef.current;
    if (!el) return;

    const controller = new PlotController(el, (t) => {
      masterClock.seek(t);
    });
    controller.setTheme(useThemeStore.getState().theme);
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
    controllerRef.current?.setTheme(theme);
  }, [theme]);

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
      customExpressions,
    });
  }, [selectedJointIndices, showAction, showErrorMode, customExpressions]);

  const handleAddExpr = (raw?: string) => {
    const expr = (raw ?? exprInput).trim();
    if (!expr) return;
    const buf = masterClock.getBuffer();
    if (buf) {
      try {
        evaluatePlotExpression(expr, buf);
        setExprError(null);
      } catch (err) {
        setExprError(err instanceof Error ? err.message : '表达式语法错误');
        return;
      }
    }
    addCustomExpression(expr);
    if (!raw) setExprInput('');
  };

  const jointNames = activeMeta?.jointNames ?? [];

  return (
    <div className="h-full w-full flex flex-col bg-[#0d0f13] overflow-hidden">
      {/* Row 1: Joint selector + Mode buttons */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1 border-b border-surface-700/80 bg-surface-850 text-[11px]">
        <div className="flex items-center gap-1 flex-wrap">
          <span className="flex items-center gap-1 text-zinc-400 font-medium mr-1">
            <Activity className="w-3.5 h-3.5 text-violet-400" />
            关节：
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
            叠加指令 action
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
            跟踪误差 |a-q|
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

      {/* Row 2: Foxglove-style Custom Expression Bar */}
      <div className="flex flex-wrap items-center gap-1.5 px-2.5 py-1 border-b border-surface-700/60 bg-surface-950/60 text-[10.5px]">
        <span className="inline-flex items-center gap-1 text-fuchsia-300 font-mono shrink-0">
          <FunctionSquare className="w-3 h-3" /> 表达式:
        </span>
        <div className="flex items-center gap-1">
          <input
            type="text"
            value={exprInput}
            onChange={(e) => {
              setExprInput(e.target.value);
              if (exprError) setExprError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddExpr();
              }
            }}
            placeholder="例如 vel(obs[2]) 或 act[4]-obs[4]"
            className="w-48 rounded bg-surface-900 border border-surface-700 px-2 py-0.5 font-mono text-[10.5px] text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-fuchsia-500"
          />
          <button
            type="button"
            onClick={() => handleAddExpr()}
            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-fuchsia-500/20 hover:bg-fuchsia-500/30 border border-fuchsia-500/40 text-fuchsia-200 font-mono"
          >
            <Plus className="w-3 h-3" /> 叠加
          </button>
        </div>

        {/* Active custom expressions */}
        {customExpressions.map((expr) => (
          <span
            key={expr}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-fuchsia-500/15 border border-fuchsia-500/40 text-fuchsia-200 font-mono"
          >
            ƒ({expr})
            <button
              type="button"
              onClick={() => removeCustomExpression(expr)}
              className="hover:text-white"
            >
              <X className="w-2.5 h-2.5" />
            </button>
          </span>
        ))}

        {/* Quick presets when none active */}
        {customExpressions.length === 0 && (
          <div className="hidden xl:flex items-center gap-1 ml-auto">
            {EXPR_PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => handleAddExpr(p)}
                className="px-1.5 py-0.5 rounded bg-surface-900 hover:bg-surface-800 border border-surface-700 text-zinc-400 hover:text-fuchsia-300 font-mono text-[9.5px]"
              >
                + {p}
              </button>
            ))}
          </div>
        )}

        {exprError && <span className="text-rose-400 font-mono text-[10px]">{exprError}</span>}
      </div>

      {/* uPlot Mount Container */}
      <div ref={plotContainerRef} className="flex-1 min-h-0 w-full px-1.5 pt-1 relative" />
    </div>
  );
}
