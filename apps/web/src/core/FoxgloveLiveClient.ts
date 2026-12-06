import type { DiagnosticLogEntry, TopicChannelInfo } from '@/core/DataSourceTypes';

export type LiveConnectionState = 'disconnected' | 'connecting' | 'connected' | 'simulated' | 'error';

export interface LiveFrameEvent {
  timestampSec: number;
  joints: Float32Array;
  action: Float32Array;
}

export interface FoxgloveLiveCallbacks {
  onStateChange: (state: LiveConnectionState, info?: string) => void;
  onTopics: (topics: TopicChannelInfo[]) => void;
  onFrame: (frame: LiveFrameEvent) => void;
  onDiagnostic: (entry: DiagnosticLogEntry) => void;
}

/**
 * Standard Foxglove WebSocket Protocol (`foxglove.websocket.v1`) live client
 * with built-in 30Hz simulated robot telemetry generator for hardware-free testing.
 */
export class FoxgloveLiveClient {
  private ws: WebSocket | null = null;
  private simTimer: number | null = null;
  private subSeq = 1;
  private readonly subToTopic = new Map<number, { topic: string; encoding: string }>();
  private readonly callbacks: FoxgloveLiveCallbacks;
  private readonly decoder = new TextDecoder('utf-8');
  private startPerfMs = 0;

  constructor(callbacks: FoxgloveLiveCallbacks) {
    this.callbacks = callbacks;
  }

  public connect(wsUrl: string): void {
    this.disconnect();
    this.callbacks.onStateChange('connecting', wsUrl);
    this.startPerfMs = performance.now();

    try {
      const ws = new WebSocket(wsUrl, ['foxglove.websocket.v1']);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      ws.onopen = () => {
        this.callbacks.onStateChange('connected', wsUrl);
        this.callbacks.onDiagnostic({
          id: `live-open-${Date.now()}`,
          timestampSec: 0,
          level: 'INFO',
          node: '/foxglove_bridge',
          message: `已建立 Foxglove WebSocket 连接: ${wsUrl}`,
        });
      };

      ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
          this.handleJsonControlMessage(ev.data);
        } else if (ev.data instanceof ArrayBuffer) {
          this.handleBinaryMessage(ev.data);
        }
      };

      ws.onerror = () => {
        this.callbacks.onStateChange('error', `无法连接至 ${wsUrl}（请确认 foxglove_bridge 已运行）`);
      };

      ws.onclose = () => {
        if (this.ws === ws) {
          this.ws = null;
          this.callbacks.onStateChange('disconnected');
        }
      };
    } catch (err) {
      this.callbacks.onStateChange(
        'error',
        err instanceof Error ? err.message : 'WebSocket 初始化失败',
      );
    }
  }

  /**
   * 30Hz live robot telemetry simulator pushing real-time poses and diagnostic heartbeats.
   */
  public startSimulatedLive(): void {
    this.disconnect();
    this.startPerfMs = performance.now();
    this.callbacks.onStateChange('simulated', 'sim://panda-rig-01 (30Hz 实时推流)');

    const simTopics: TopicChannelInfo[] = [
      {
        id: 'live-ch-1',
        name: '/joint_states',
        schemaName: 'sensor_msgs/msg/JointState',
        encoding: 'foxglove.ws.v1/json',
        messageCount: 0,
        hz: 30.0,
        bandwidthKbps: 18.4,
        kind: 'joint_state',
        fields: ['position[0..7]', 'velocity[0..7]', 'effort[0..7]'],
      },
      {
        id: 'live-ch-2',
        name: '/teleop/action_cmd',
        schemaName: 'episcope_msgs/msg/JointCommand',
        encoding: 'foxglove.ws.v1/json',
        messageCount: 0,
        hz: 30.0,
        bandwidthKbps: 12.1,
        kind: 'action',
        fields: ['target_position[0..7]'],
      },
      {
        id: 'live-ch-3',
        name: '/rosout',
        schemaName: 'rcl_interfaces/msg/Log',
        encoding: 'foxglove.ws.v1/json',
        messageCount: 1,
        hz: 1.0,
        bandwidthKbps: 0.8,
        kind: 'diagnostics',
        fields: ['level', 'name', 'msg'],
      },
    ];
    this.callbacks.onTopics(simTopics);
    this.callbacks.onDiagnostic({
      id: `sim-start-${Date.now()}`,
      timestampSec: 0,
      level: 'INFO',
      node: '/teleop_bridge',
      message: '已接入模拟真机 30Hz 遥操作实时流（sim://panda-rig-01）',
    });

    const basePose = [0.0, -0.45, 0.0, -2.15, 0.0, 1.72, 0.78, 0.036];
    const amp = [0.65, 0.35, 0.4, 0.42, 0.48, 0.35, 0.6, 0.016];
    const joints = new Float32Array(8);
    const action = new Float32Array(8);
    let tickCount = 0;

    this.simTimer = window.setInterval(() => {
      const t = (performance.now() - this.startPerfMs) / 1000;
      for (let j = 0; j < 7; j++) {
        const w = 1.1 + j * 0.23;
        action[j] = basePose[j] + amp[j] * Math.sin(w * (t + 0.035));
        joints[j] = basePose[j] + amp[j] * Math.sin(w * t);
      }
      const grip = Math.sin(t * 0.9) > 0 ? 0.036 : 0.008;
      action[7] = grip;
      joints[7] = grip;

      this.callbacks.onFrame({ timestampSec: t, joints, action });

      tickCount++;
      if (tickCount % 90 === 0) {
        this.callbacks.onDiagnostic({
          id: `sim-hb-${tickCount}`,
          timestampSec: Number(t.toFixed(2)),
          level: 'INFO',
          node: '/franka_control',
          message: `实时伺服控制环正常：控制频率 1000Hz，遥操作流延迟 ${(2.1 + (tickCount % 5) * 0.3).toFixed(1)} ms`,
        });
      }
    }, 33);
  }

  private handleJsonControlMessage(raw: string): void {
    try {
      const msg = JSON.parse(raw) as Record<string, unknown>;
      const op = msg.op;

      if (op === 'serverInfo') {
        const name = String(msg.name ?? 'Foxglove Bridge');
        this.callbacks.onStateChange('connected', name);
      } else if (op === 'advertise' && Array.isArray(msg.channels)) {
        const subs: Array<{ id: number; channelId: number }> = [];
        const topics: TopicChannelInfo[] = [];

        for (const ch of msg.channels as Array<Record<string, unknown>>) {
          const channelId = Number(ch.id);
          const topic = String(ch.topic ?? '');
          const schemaName = String(ch.schemaName ?? 'unknown');
          const encoding = String(ch.encoding ?? 'json');

          const subId = this.subSeq++;
          this.subToTopic.set(subId, { topic, encoding });
          subs.push({ id: subId, channelId });

          topics.push({
            id: `ws-ch-${channelId}`,
            name: topic,
            schemaName,
            encoding,
            messageCount: 0,
            hz: 0,
            bandwidthKbps: 0,
            kind: topic.includes('joint') ? 'joint_state' : 'generic',
            fields: [`schema:${schemaName}`],
          });
        }

        this.callbacks.onTopics(topics);
        if (this.ws && subs.length > 0) {
          this.ws.send(JSON.stringify({ op: 'subscribe', subscriptions: subs }));
        }
      }
    } catch {
      // ignore malformed control JSON
    }
  }

  private handleBinaryMessage(buffer: ArrayBuffer): void {
    if (buffer.byteLength < 13) return;
    const view = new DataView(buffer);
    const opcode = view.getUint8(0);
    if (opcode !== 0x01) return; // Message Data opcode

    const subId = view.getUint32(1, true);
    const info = this.subToTopic.get(subId);
    if (!info || info.encoding !== 'json') return;

    const payloadBytes = new Uint8Array(buffer, 13);
    try {
      const obj = JSON.parse(this.decoder.decode(payloadBytes)) as Record<string, unknown>;
      const t = (performance.now() - this.startPerfMs) / 1000;
      if (Array.isArray(obj.position)) {
        const arr = (obj.position as unknown[]).map(Number);
        const joints = new Float32Array(arr);
        this.callbacks.onFrame({ timestampSec: t, joints, action: joints });
      }
    } catch {
      // ignore non-JSON payload
    }
  }

  public disconnect(): void {
    if (this.simTimer !== null) {
      window.clearInterval(this.simTimer);
      this.simTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.subToTopic.clear();
    this.callbacks.onStateChange('disconnected');
  }
}
