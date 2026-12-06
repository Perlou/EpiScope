import { useState } from 'react';
import { Search, Terminal } from 'lucide-react';
import type { DiagnosticLevel } from '@/core/DataSourceTypes';
import { masterClock } from '@/core/MasterClock';
import { useStudioStore } from '@/store/useStudioStore';

const LEVEL_BADGE: Record<DiagnosticLevel, string> = {
  INFO: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
  WARN: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
  ERROR: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
};

export function DiagnosticsPanel() {
  const diagnostics = useStudioStore((s) => s.diagnostics);
  const [levelFilter, setLevelFilter] = useState<'ALL' | DiagnosticLevel>('ALL');
  const [query, setQuery] = useState('');

  const filtered = diagnostics.filter((d) => {
    if (levelFilter !== 'ALL' && d.level !== levelFilter) return false;
    if (query.trim()) {
      const kw = query.trim().toLowerCase();
      return (
        d.message.toLowerCase().includes(kw) ||
        d.node.toLowerCase().includes(kw)
      );
    }
    return true;
  });

  return (
    <div className="h-full w-full flex flex-col bg-surface-900 text-zinc-200 overflow-hidden">
      {/* Toolbar */}
      <div className="px-2.5 py-1.5 bg-surface-850 border-b border-surface-700 flex items-center justify-between gap-2 text-[11px]">
        <span className="flex items-center gap-1.5 font-medium text-zinc-200 shrink-0">
          <Terminal className="w-3.5 h-3.5 text-violet-400" />
          日志与诊断（{filtered.length}）
        </span>

        <div className="flex items-center gap-1">
          {(['ALL', 'INFO', 'WARN', 'ERROR'] as const).map((lv) => (
            <button
              key={lv}
              type="button"
              onClick={() => setLevelFilter(lv)}
              className={`px-1.5 py-0.5 rounded font-mono text-[10px] border transition-colors ${
                levelFilter === lv
                  ? 'bg-violet-500/20 text-violet-200 border-violet-500/50'
                  : 'bg-surface-900 text-zinc-400 border-surface-700 hover:text-zinc-200'
              }`}
            >
              {lv === 'ALL' ? '全部' : lv}
            </button>
          ))}
        </div>
      </div>

      {/* Search */}
      <div className="px-2 py-1.5 border-b border-surface-700/70 bg-surface-950/40">
        <div className="relative">
          <Search className="w-3 h-3 text-zinc-500 absolute left-2 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="检索节点或日志内容（点击日志行可跳转时间轴）..."
            className="w-full rounded bg-surface-900 border border-surface-700 pl-6 pr-2 py-1 text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-violet-500"
          />
        </div>
      </div>

      {/* Log rows */}
      <div className="flex-1 overflow-y-auto divide-y divide-surface-700/50 font-mono text-[10.5px]">
        {filtered.length === 0 ? (
          <div className="p-6 text-center text-zinc-500">暂无匹配日志</div>
        ) : (
          filtered.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                masterClock.pause();
                masterClock.seek(item.timestampSec);
                if (item.jointName) {
                  masterClock.setHighlight({
                    jointName: item.jointName,
                    reason: item.message,
                    timestampSec: item.timestampSec,
                    zoomWindowSec: 3.0,
                  });
                }
              }}
              className="w-full text-left px-2.5 py-1.5 hover:bg-surface-800/80 transition-colors flex items-start gap-2"
            >
              <span className="text-zinc-500 shrink-0 tabular-nums w-12">
                {item.timestampSec.toFixed(2)}s
              </span>
              <span
                className={`px-1 py-0 rounded border text-[9.5px] shrink-0 ${LEVEL_BADGE[item.level]}`}
              >
                {item.level}
              </span>
              <span className="text-violet-300 shrink-0 max-w-[110px] truncate">{item.node}</span>
              <span className="text-zinc-300 break-words leading-snug">{item.message}</span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
