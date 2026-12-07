import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  CheckCircle2,
  Crosshair,
  Loader2,
  Send,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Wrench,
} from 'lucide-react';
import { useAuthStore } from '@/store/useAuthStore';
import { useCopilotStore } from '@/store/useCopilotStore';
import { useEpisodeStore } from '@/store/useEpisodeStore';

const QUICK_PROMPTS = [
  '列出掉帧最严重的 3 条待复核轨迹',
  '分析当前轨迹的异常并跳到最严重帧',
  '排查当前轨迹跟踪误差超限的关节并跳转',
];

const TOOL_LABELS: Record<string, string> = {
  query_episodes: '检索轨迹库',
  analyze_episode_qa: '分析预检报告',
  seek_viewport: '3D 视口跳转',
};

export function CopilotPanel() {
  const messages = useCopilotStore((s) => s.messages);
  const streaming = useCopilotStore((s) => s.streaming);
  const sendMessage = useCopilotStore((s) => s.sendMessage);
  const submitFeedback = useCopilotStore((s) => s.submitFeedback);
  const replayClientAction = useCopilotStore((s) => s.replayClientAction);
  const clearMessages = useCopilotStore((s) => s.clearMessages);
  const setShowObservabilityModal = useCopilotStore((s) => s.setShowObservabilityModal);

  const activeMeta = useEpisodeStore((s) => s.activeMeta);
  const quota = useAuthStore((s) => s.quota);
  const [input, setInput] = useState('');
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleSend = () => {
    if (!input.trim() || streaming) return;
    const text = input;
    setInput('');
    void sendMessage(text);
  };

  return (
    <div className="h-full w-full flex flex-col bg-surface-900 text-zinc-200 overflow-hidden">
      {/* Header strip */}
      <div className="px-2.5 py-1.5 bg-surface-850 border-b border-surface-700 flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-1.5 min-w-0">
          <Bot className="w-3.5 h-3.5 text-violet-400 shrink-0" />
          <span className="font-medium text-zinc-200 truncate">EpiCopilot 智能质检助手</span>
          {activeMeta && (
            <span className="font-mono text-[10px] text-zinc-500 truncate">
              · {activeMeta.episodeCode}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {quota && (
            <span
              className={`px-1.5 py-0.5 rounded border font-mono text-[10px] tabular-nums ${
                quota.ai_calls_remaining === 0
                  ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                  : quota.ai_calls_used / Math.max(quota.ai_quota_monthly, 1) >= 0.8
                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                    : 'bg-surface-900 text-zinc-300 border-surface-700'
              }`}
              title={`组织「${quota.org_name}」本月 AI 配额（Copilot + VLM + 搜帧）`}
            >
              AI {quota.ai_calls_used}/{quota.ai_quota_monthly}
            </span>
          )}
          <button
            type="button"
            onClick={() => setShowObservabilityModal(true)}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-violet-500/15 hover:bg-violet-500/25 text-violet-300 border border-violet-500/35 text-[10px] transition-colors"
            title="打开 Agent Observability 监控面板"
          >
            <Activity className="w-3 h-3" /> Trace 监控
          </button>
          <button
            type="button"
            onClick={clearMessages}
            className="p-1 rounded text-zinc-500 hover:text-zinc-200 hover:bg-surface-800"
            title="清空当前对话"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Message stream */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2.5">
        {messages.map((msg) => {
          const isUser = msg.role === 'user';
          return (
            <div
              key={msg.id}
              className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[94%] rounded-md px-2.5 py-2 text-[11.5px] leading-relaxed border ${
                  isUser
                    ? 'bg-violet-600/20 border-violet-500/40 text-zinc-100'
                    : 'bg-surface-850 border-surface-700 text-zinc-200 w-full'
                }`}
              >
                {/* Tool Call Capsules */}
                {!isUser && msg.toolCalls && msg.toolCalls.length > 0 && (
                  <div className="mb-2 space-y-1">
                    {msg.toolCalls.map((tc) => (
                      <div
                        key={tc.callId}
                        className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-surface-950/70 border border-surface-700/80 text-[10px] font-mono"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          {tc.running ? (
                            <Loader2 className="w-3 h-3 text-violet-400 animate-spin shrink-0" />
                          ) : (
                            <CheckCircle2
                              className={`w-3 h-3 shrink-0 ${
                                tc.ok ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            />
                          )}
                          <Wrench className="w-3 h-3 text-zinc-500 shrink-0" />
                          <span className="text-violet-300 shrink-0">
                            {TOOL_LABELS[tc.name] ?? tc.name}
                          </span>
                          {tc.summary && (
                            <span className="text-zinc-400 truncate">— {tc.summary}</span>
                          )}
                        </div>
                        {tc.latencyMs !== undefined && (
                          <span className="text-zinc-500 shrink-0 tabular-nums">
                            {tc.latencyMs}ms
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Dispatched 3D Viewport Actions */}
                {!isUser && msg.clientActions && msg.clientActions.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {msg.clientActions.map((act, idx) => (
                      <button
                        key={`${msg.id}-act-${idx}`}
                        type="button"
                        onClick={() => void replayClientAction(act)}
                        className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-orange-500/15 hover:bg-orange-500/25 border border-orange-500/40 text-orange-200 text-[10.5px] font-mono transition-colors"
                      >
                        <Crosshair className="w-3 h-3 text-orange-400" />
                        <span>
                          已联动 3D 视口跳转 {act.payload.timestamp.toFixed(2)}s
                          {act.payload.highlight_joint
                            ? ` · 高亮 ${act.payload.highlight_joint}`
                            : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Message Body */}
                <div className="whitespace-pre-wrap break-words">
                  {msg.content || (msg.status === 'streaming' ? '正在分析工具结果...' : '')}
                </div>

                {/* Observability Footer + Thumbs Up/Down */}
                {!isUser && msg.traceId && msg.status !== 'streaming' && (
                  <div className="mt-2 pt-1.5 border-t border-surface-700/70 flex items-center justify-between gap-2 text-[10px] font-mono text-zinc-500">
                    <div className="flex items-center gap-2 truncate tabular-nums">
                      <span title={`Trace ID: ${msg.traceId}`}>
                        trace:{msg.traceId.slice(0, 8)}
                      </span>
                      {msg.totalLatencyMs !== undefined && <span>{msg.totalLatencyMs}ms</span>}
                      {msg.totalTokens !== undefined && <span>{msg.totalTokens} tok</span>}
                      {msg.status === 'fallback' && (
                        <span className="px-1 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                          规则降级
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void submitFeedback(msg.id, msg.traceId!, 1)}
                        title="有帮助（点赞）"
                        className={`p-1 rounded border transition-colors ${
                          msg.feedbackScore === 1
                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                            : 'bg-surface-900 text-zinc-400 border-surface-700 hover:text-zinc-100'
                        }`}
                      >
                        <ThumbsUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void submitFeedback(msg.id, msg.traceId!, -1)}
                        title="回答不准确（点踩）"
                        className={`p-1 rounded border transition-colors ${
                          msg.feedbackScore === -1
                            ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                            : 'bg-surface-900 text-zinc-400 border-surface-700 hover:text-zinc-100'
                        }`}
                      >
                        <ThumbsDown className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}
        <div ref={scrollEndRef} />
      </div>

      {/* Starter Prompt Chips */}
      <div className="px-2.5 py-1.5 border-t border-surface-700/70 bg-surface-950/40 flex flex-wrap gap-1">
        {QUICK_PROMPTS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={streaming}
            onClick={() => void sendMessage(q)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-[10px] text-zinc-300 hover:text-violet-200 transition-colors disabled:opacity-40"
          >
            <Sparkles className="w-2.5 h-2.5 text-violet-400" />
            <span>{q}</span>
          </button>
        ))}
      </div>

      {/* Input Box */}
      <div className="p-2 border-t border-surface-700 bg-surface-900 flex items-center gap-1.5">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              handleSend();
            }
          }}
          placeholder="输入指令，例如：分析当前异常并跳到最严重帧 / 跳到 8.5s 看 J3..."
          className="flex-1 rounded bg-surface-950 border border-surface-700 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-violet-500"
        />
        <button
          type="button"
          disabled={streaming || !input.trim()}
          onClick={handleSend}
          className="px-3 py-1.5 rounded bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1 shrink-0 transition-colors"
        >
          {streaming ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          <span>发送</span>
        </button>
      </div>
    </div>
  );
}
