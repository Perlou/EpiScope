import { create } from 'zustand';
import {
  dispatchAgentClientAction,
  type ClientActionEnvelope,
} from '@/core/AgentActionDispatcher';
import { apiClient } from '@/services/apiClient';
import { streamCopilotChat } from '@/services/copilotStream';
import { registerAuthSessionResetListener, useAuthStore } from '@/store/useAuthStore';
import { useEpisodeStore } from '@/store/useEpisodeStore';

export interface ToolCallBadge {
  callId: string;
  name: string;
  running: boolean;
  ok?: boolean;
  latencyMs?: number;
  summary?: string;
}

export interface CopilotMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  traceId?: string;
  status?: 'streaming' | 'success' | 'fallback' | 'timeout' | 'error';
  provider?: string;
  modelName?: string;
  totalLatencyMs?: number;
  totalTokens?: number;
  toolCalls?: ToolCallBadge[];
  clientActions?: ClientActionEnvelope[];
  feedbackScore?: 1 | -1 | null;
}

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `msg-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

interface CopilotStoreState {
  sessionId: string;
  messages: CopilotMessage[];
  streaming: boolean;
  showObservabilityModal: boolean;

  sendMessage: (text: string) => Promise<void>;
  submitFeedback: (messageId: string, traceId: string, score: 1 | -1) => Promise<void>;
  replayClientAction: (action: ClientActionEnvelope) => Promise<void>;
  clearMessages: () => void;
  setShowObservabilityModal: (show: boolean) => void;
}

export const useCopilotStore = create<CopilotStoreState>((set, get) => ({
  sessionId: makeId(),
  messages: [
    {
      id: 'welcome-msg',
      role: 'assistant',
      content:
        '你好！我是 **EpiCopilot** 智能质检助手。你可以让我检索异常 Episode、分析当前轨迹预检报告，或直接命令我**跳转 3D 视口并高亮异常关节**。',
      status: 'success',
    },
  ],
  streaming: false,
  showObservabilityModal: false,

  sendMessage: async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || get().streaming) return;

    const { mode, token } = useAuthStore.getState();
    const epState = useEpisodeStore.getState();

    const userMsg: CopilotMessage = {
      id: makeId(),
      role: 'user',
      content: trimmed,
    };
    const assistantId = makeId();
    const assistantPlaceholder: CopilotMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      status: 'streaming',
      toolCalls: [],
      clientActions: [],
      feedbackScore: null,
    };

    const history = get()
      .messages.filter((m) => m.id !== 'welcome-msg' && m.content.trim())
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content }));

    set((s) => ({
      messages: [...s.messages, userMsg, assistantPlaceholder],
      streaming: true,
    }));

    const updateAssistant = (updater: (m: CopilotMessage) => CopilotMessage) => {
      set((s) => ({
        messages: s.messages.map((m) => (m.id === assistantId ? updater(m) : m)),
      }));
    };

    if (mode !== 'api' || !token) {
      // Offline local fallback directly using activeMeta
      const meta = epState.activeMeta;
      const topAnom = meta?.anomalies[0];
      if (topAnom) {
        const action: ClientActionEnvelope = {
          action: 'seek_viewport',
          payload: {
            episode_id: meta.episodeId,
            timestamp: topAnom.startTimeSec,
            highlight_joint: topAnom.jointName,
            pause: true,
            zoom_window_sec: 3.0,
            reason: topAnom.comment,
          },
        };
        await dispatchAgentClientAction(action);
        updateAssistant((m) => ({
          ...m,
          status: 'fallback',
          provider: 'offline_browser',
          content: `*(离线演示模式)* 已在本地检测到 **${meta.anomalies.length}** 条异常，已联动 3D 视口跳转至 **${topAnom.startTimeSec.toFixed(2)}s**。\n> ${topAnom.comment}`,
          clientActions: [action],
        }));
      } else {
        updateAssistant((m) => ({
          ...m,
          status: 'fallback',
          content: '当前为离线模式且未检测到异常帧；连接在线 API 后可使用完整多轮 Tool Calling 与 Trace 观测。',
        }));
      }
      set({ streaming: false });
      return;
    }

    try {
      await streamCopilotChat(
        token,
        {
          session_id: get().sessionId,
          episode_id: epState.activeEpisodeId,
          message: trimmed,
          history,
        },
        (ev) => {
          switch (ev.event) {
            case 'trace_start':
              updateAssistant((m) => ({ ...m, traceId: ev.data.trace_id }));
              break;
            case 'tool_call_start':
              updateAssistant((m) => ({
                ...m,
                toolCalls: [
                  ...(m.toolCalls ?? []),
                  { callId: ev.data.call_id, name: ev.data.name, running: true },
                ],
              }));
              break;
            case 'tool_call_end':
              updateAssistant((m) => ({
                ...m,
                toolCalls: (m.toolCalls ?? []).map((tc) =>
                  tc.callId === ev.data.call_id
                    ? {
                        ...tc,
                        running: false,
                        ok: ev.data.ok,
                        latencyMs: ev.data.latency_ms,
                        summary: ev.data.summary,
                      }
                    : tc,
                ),
              }));
              break;
            case 'client_action': {
              const envelope = ev.data;
              updateAssistant((m) => ({
                ...m,
                clientActions: [...(m.clientActions ?? []), envelope],
              }));
              // ARCHITECTURAL RED LINE: Imperatively drive MasterClock + 3D viewport!
              void dispatchAgentClientAction(envelope, {
                getActiveEpisodeId: () => useEpisodeStore.getState().activeEpisodeId,
                loadEpisodeById: (id) => useEpisodeStore.getState().loadEpisodeById(id),
              });
              break;
            }
            case 'token':
              updateAssistant((m) => ({ ...m, content: m.content + ev.data.delta }));
              break;
            case 'done':
              updateAssistant((m) => ({
                ...m,
                traceId: ev.data.trace_id,
                status: ev.data.status,
                totalLatencyMs: ev.data.total_latency_ms,
                totalTokens: ev.data.total_tokens,
                provider: ev.data.provider,
                modelName: ev.data.model_name,
              }));
              break;
            case 'error':
              updateAssistant((m) => ({
                ...m,
                status: 'error',
                content: m.content || ev.data.message,
              }));
              break;
          }
        },
      );
    } catch (err) {
      updateAssistant((m) => ({
        ...m,
        status: 'error',
        content: err instanceof Error ? err.message : 'EpiCopilot 对话失败',
      }));
    } finally {
      set({ streaming: false });
      void useAuthStore.getState().refreshQuota();
    }
  },

  submitFeedback: async (messageId, traceId, score) => {
    const { token } = useAuthStore.getState();
    if (!token) return;
    try {
      await apiClient.submitTraceFeedback(token, traceId, score);
      set((s) => ({
        messages: s.messages.map((m) =>
          m.id === messageId ? { ...m, feedbackScore: score } : m,
        ),
      }));
    } catch {
      // ignore transient feedback error
    }
  },

  replayClientAction: async (action) => {
    await dispatchAgentClientAction(action, {
      getActiveEpisodeId: () => useEpisodeStore.getState().activeEpisodeId,
      loadEpisodeById: (id) => useEpisodeStore.getState().loadEpisodeById(id),
    });
  },

  clearMessages: () =>
    set({
      sessionId: makeId(),
      messages: [
        {
          id: 'welcome-msg',
          role: 'assistant',
          content: '会话已重置。请问需要排查哪条 Episode 或定位哪类异常帧？',
          status: 'success',
        },
      ],
    }),

  setShowObservabilityModal: (show) => set({ showObservabilityModal: show }),
}));

registerAuthSessionResetListener(() => {
  useCopilotStore.getState().clearMessages();
});
