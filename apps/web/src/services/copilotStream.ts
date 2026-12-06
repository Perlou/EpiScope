import type { ClientActionEnvelope } from '@/core/AgentActionDispatcher';
import { resolveApiUrl } from '@/services/apiClient';

export type CopilotSseEvent =
  | { event: 'trace_start'; data: { trace_id: string; episode_id: string | null; session_id?: string } }
  | { event: 'tool_call_start'; data: { call_id: string; name: string; args: Record<string, unknown> } }
  | {
      event: 'tool_call_end';
      data: {
        call_id: string;
        name: string;
        ok: boolean;
        latency_ms: number;
        summary: string;
        error?: string | null;
      };
    }
  | { event: 'client_action'; data: ClientActionEnvelope }
  | { event: 'token'; data: { delta: string } }
  | {
      event: 'done';
      data: {
        trace_id: string;
        status: 'success' | 'fallback' | 'timeout' | 'error';
        total_latency_ms: number;
        llm_latency_ms?: number;
        tool_latency_ms?: number;
        total_tokens: number;
        provider?: string;
        model_name?: string;
      };
    }
  | { event: 'error'; data: { trace_id?: string; code?: string; message: string } };

export interface CopilotChatPayload {
  session_id: string;
  episode_id: string | null;
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}

/**
 * Streaming POST SSE consumer for `/api/v1/agent/chat`.
 */
export async function streamCopilotChat(
  token: string,
  payload: CopilotChatPayload,
  onEvent: (ev: CopilotSseEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(resolveApiUrl('/api/v1/agent/chat'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    let msg = `EpiCopilot 请求失败 (${res.status})`;
    try {
      const j = (await res.json()) as { detail?: string };
      if (j.detail) msg = j.detail;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }

  if (!res.body) {
    throw new Error('SSE 响应流为空');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const flushBlock = (block: string) => {
    const trimmed = block.trim();
    if (!trimmed) return;
    let eventName = '';
    const dataLines: string[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (!eventName || dataLines.length === 0) return;
    try {
      const parsed = JSON.parse(dataLines.join('\n')) as unknown;
      onEvent({ event: eventName, data: parsed } as CopilotSseEvent);
    } catch {
      // ignore malformed chunk
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() ?? '';
    for (const part of parts) {
      flushBlock(part);
    }
  }

  if (buffer.trim()) {
    flushBlock(buffer);
  }
}
