import { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Layers,
  Plus,
  Radio,
  Search,
} from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';

const KIND_BADGE: Record<string, string> = {
  joint_state: 'text-violet-300 bg-violet-500/15 border-violet-500/35',
  action: 'text-sky-300 bg-sky-500/15 border-sky-500/35',
  tf: 'text-amber-300 bg-amber-500/15 border-amber-500/35',
  pointcloud: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/35',
  image: 'text-pink-300 bg-pink-500/15 border-pink-500/35',
  diagnostics: 'text-rose-300 bg-rose-500/15 border-rose-500/35',
  generic: 'text-zinc-300 bg-zinc-700/30 border-zinc-600/40',
};

export function TopicTreePanel() {
  const topics = useStudioStore((s) => s.topics);
  const selectedTopicName = useStudioStore((s) => s.selectedTopicName);
  const setSelectedTopicName = useStudioStore((s) => s.setSelectedTopicName);
  const addCustomExpression = useStudioStore((s) => s.addCustomExpression);
  const sourceLabel = useStudioStore((s) => s.sourceLabel);

  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({
    '/observation/state': true,
  });

  const filtered = topics.filter((t) => {
    if (!query.trim()) return true;
    const kw = query.trim().toLowerCase();
    return (
      t.name.toLowerCase().includes(kw) ||
      t.schemaName.toLowerCase().includes(kw)
    );
  });

  const toggleExpand = (name: string) => {
    setExpanded((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  return (
    <div className="h-full w-full flex flex-col bg-surface-900 text-zinc-200 overflow-hidden">
      <div className="px-2.5 py-1.5 bg-surface-850 border-b border-surface-700 flex items-center justify-between text-[11px]">
        <span className="flex items-center gap-1.5 font-medium text-zinc-200">
          <Layers className="w-3.5 h-3.5 text-violet-400" />
          Topic 数据流树（{topics.length}）
        </span>
        <span className="font-mono text-[10px] text-zinc-500 truncate max-w-[140px]">
          {sourceLabel}
        </span>
      </div>

      {/* Filter input */}
      <div className="px-2 py-1.5 border-b border-surface-700/70 bg-surface-950/40">
        <div className="relative">
          <Search className="w-3 h-3 text-zinc-500 absolute left-2 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="过滤 Topic 路径或 Schema 类型..."
            className="w-full rounded bg-surface-900 border border-surface-700 pl-6 pr-2 py-1 text-[11px] font-mono text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-violet-500"
          />
        </div>
      </div>

      {/* Topic list */}
      <div className="flex-1 overflow-y-auto divide-y divide-surface-700/60">
        {filtered.length === 0 ? (
          <div className="p-6 text-center text-xs text-zinc-500">未匹配到任何 Topic 通道</div>
        ) : (
          filtered.map((t) => {
            const isSelected = t.name === selectedTopicName;
            const isOpen = Boolean(expanded[t.name]);
            return (
              <div key={t.id} className="text-[11px]">
                <div
                  className={`px-2 py-1.5 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-violet-500/12 text-zinc-100'
                      : 'hover:bg-surface-800/70 text-zinc-300'
                  }`}
                  onClick={() => {
                    setSelectedTopicName(t.name);
                    toggleExpand(t.name);
                  }}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    {isOpen ? (
                      <ChevronDown className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                    )}
                    <Radio className="w-3 h-3 text-violet-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="font-mono font-medium truncate">{t.name}</div>
                      <div className="font-mono text-[9.5px] text-zinc-500 truncate">
                        {t.schemaName} · {t.encoding}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-col items-end font-mono text-[10px] shrink-0 tabular-nums">
                    <span className={`px-1 py-0 rounded border text-[9.5px] ${KIND_BADGE[t.kind] ?? KIND_BADGE.generic}`}>
                      {t.hz} Hz
                    </span>
                    <span className="text-zinc-500 mt-0.5">
                      {t.messageCount} 帧 · {t.bandwidthKbps} kbps
                    </span>
                  </div>
                </div>

                {isOpen && t.fields.length > 0 && (
                  <div className="bg-surface-950/60 border-t border-surface-700/50 pl-7 pr-2 py-1 space-y-0.5">
                    {t.fields.map((field) => {
                      const exprMatch = field.match(/^((?:obs|act)\[\d+\])/);
                      return (
                        <div
                          key={field}
                          className="flex items-center justify-between gap-2 py-0.5 font-mono text-[10px] text-zinc-400"
                        >
                          <span className="truncate">{field}</span>
                          {exprMatch && (
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  addCustomExpression(`vel(${exprMatch[1]})`);
                                }}
                                title="将该关节角速度曲线叠加到 Plot 面板"
                                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-surface-850 hover:bg-violet-500/20 border border-surface-700 text-[9.5px] text-violet-300"
                              >
                                <Plus className="w-2.5 h-2.5" /> 速度
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const idx = exprMatch[1].match(/\d+/)?.[0] ?? '0';
                                  addCustomExpression(`act[${idx}] - obs[${idx}]`);
                                }}
                                title="将该关节跟踪误差叠加到 Plot 面板"
                                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-surface-850 hover:bg-sky-500/20 border border-surface-700 text-[9.5px] text-sky-300"
                              >
                                <Plus className="w-2.5 h-2.5" /> 误差
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
