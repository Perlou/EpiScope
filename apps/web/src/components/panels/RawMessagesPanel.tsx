import { useEffect, useRef, useState } from 'react';
import { Braces, Check, Copy, Lock, Unlock } from 'lucide-react';
import { masterClock, type FrameSample } from '@/core/MasterClock';
import { useStudioStore } from '@/store/useStudioStore';

/**
 * Foxglove-style Raw Messages frame inspector.
 * ARCHITECTURAL RED LINE: Subscribes to MasterClock and updates the JSON <pre> via DOM Ref
 * throttled to ~12Hz so 60 FPS playback causes ZERO React re-renders.
 */
export function RawMessagesPanel() {
  const topics = useStudioStore((s) => s.topics);
  const selectedTopicName = useStudioStore((s) => s.selectedTopicName);
  const setSelectedTopicName = useStudioStore((s) => s.setSelectedTopicName);
  const diagnostics = useStudioStore((s) => s.diagnostics);

  const [frozen, setFrozen] = useState(false);
  const [copied, setCopied] = useState(false);
  const preRef = useRef<HTMLPreElement | null>(null);
  const frozenRef = useRef(false);
  frozenRef.current = frozen;
  const topicRef = useRef(selectedTopicName);
  topicRef.current = selectedTopicName;
  const diagRef = useRef(diagnostics);
  diagRef.current = diagnostics;

  useEffect(() => {
    let lastRenderMs = 0;

    const buildFrameJson = (sample: FrameSample): string => {
      const buf = masterClock.getBuffer();
      const topic = topicRef.current;
      const jointNames = buf?.payload.jointNames ?? [];

      if (topic === '/observation/state' || topic === '/joint_states') {
        const positions: Record<string, number> = {};
        const trackingError: Record<string, number> = {};
        for (let i = 0; i < sample.obsJoints.length; i++) {
          const name = jointNames[i] ?? `joint_${i}`;
          positions[name] = Number(sample.obsJoints[i].toFixed(4));
          trackingError[name] = Number((sample.actJoints[i] - sample.obsJoints[i]).toFixed(4));
        }
        return JSON.stringify(
          {
            topic,
            header: {
              stamp_sec: Number(sample.timeSec.toFixed(4)),
              frame_index: sample.frameIndex,
              interp_alpha: Number(sample.alpha.toFixed(3)),
            },
            position_rad: positions,
            tracking_error_rad: trackingError,
          },
          null,
          2,
        );
      }

      if (topic === '/action' || topic === '/teleop/action_cmd') {
        const target: Record<string, number> = {};
        for (let i = 0; i < sample.actJoints.length; i++) {
          const name = jointNames[i] ?? `joint_${i}`;
          target[name] = Number(sample.actJoints[i].toFixed(4));
        }
        return JSON.stringify(
          {
            topic,
            header: {
              stamp_sec: Number(sample.timeSec.toFixed(4)),
              frame_index: sample.frameIndex,
            },
            target_command_rad: target,
          },
          null,
          2,
        );
      }

      if (topic === '/diagnostics' || topic === '/rosout') {
        const recent = diagRef.current
          .filter((d) => d.timestampSec <= sample.timeSec + 0.05)
          .slice(-5);
        return JSON.stringify(
          {
            topic,
            stamp_sec: Number(sample.timeSec.toFixed(4)),
            active_entries: recent,
          },
          null,
          2,
        );
      }

      return JSON.stringify(
        {
          topic,
          header: {
            stamp_sec: Number(sample.timeSec.toFixed(4)),
            frame_index: sample.frameIndex,
            duration_sec: Number(sample.durationSec.toFixed(3)),
          },
          schema:
            useStudioStore.getState().topics.find((t) => t.name === topic)?.schemaName ??
            'unknown',
          joint_count: sample.obsJoints.length,
        },
        null,
        2,
      );
    };

    const unsub = masterClock.subscribeTick((sample) => {
      if (frozenRef.current || !preRef.current) return;
      const now = performance.now();
      if (sample.isPlaying && now - lastRenderMs < 80) return; // ~12Hz throttle during playback
      lastRenderMs = now;
      preRef.current.textContent = buildFrameJson(sample);
    });

    return () => unsub();
  }, [selectedTopicName]);

  const handleCopy = async () => {
    if (!preRef.current?.textContent) return;
    try {
      await navigator.clipboard.writeText(preRef.current.textContent);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      // ignore clipboard restrictions
    }
  };

  return (
    <div className="h-full w-full flex flex-col bg-surface-900 text-zinc-200 overflow-hidden">
      {/* Toolbar */}
      <div className="px-2.5 py-1.5 bg-surface-850 border-b border-surface-700 flex items-center justify-between gap-1.5 text-[11px]">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <Braces className="w-3.5 h-3.5 text-violet-400 shrink-0" />
          <select
            value={selectedTopicName}
            onChange={(e) => setSelectedTopicName(e.target.value)}
            className="flex-1 min-w-0 rounded bg-surface-950 border border-surface-700 px-1.5 py-0.5 font-mono text-[10.5px] text-violet-200 focus:outline-none focus:border-violet-500"
          >
            {topics.length === 0 ? (
              <option value="/observation/state">/observation/state</option>
            ) : (
              topics.map((t) => (
                <option key={t.id} value={t.name}>
                  {t.name}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setFrozen(!frozen)}
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] transition-colors ${
              frozen
                ? 'bg-amber-500/15 text-amber-200 border-amber-500/40'
                : 'bg-surface-900 text-zinc-300 border-surface-700 hover:bg-surface-800'
            }`}
          >
            {frozen ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
            <span>{frozen ? '已冻结' : '跟随帧'}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-surface-900 hover:bg-surface-800 border border-surface-700 text-[10px] text-zinc-300"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
        </div>
      </div>

      {/* Live DOM-Ref JSON Viewer */}
      <pre
        ref={preRef}
        className="flex-1 min-h-0 overflow-auto p-2.5 m-0 bg-[#0b0d12] font-mono text-[10.5px] leading-relaxed text-zinc-300 select-text"
      >
        正在等待帧数据...
      </pre>
    </div>
  );
}
