import type { DiagnosticLogEntry, TopicChannelInfo } from '@/core/DataSourceTypes';
import type { LiveRawMessage } from '@/core/LiveMcapRecorder';
import {
  decodeRos2CompressedImage,
  decodeRos2JointState,
  decodeRos2PointCloud2,
  encodeRos2JointState,
  type DecodedRos2CompressedImage,
  type DecodedRos2PointCloud2,
} from '@/core/Ros2CdrDecoder';

export type LiveConnectionState = 'disconnected' | 'connecting' | 'connected' | 'simulated' | 'error';

export interface LiveFrameEvent {
  timestampSec: number;
  joints: Float32Array;
  action: Float32Array;
}

export interface LiveCameraFrameEvent {
  topic: string;
  image: DecodedRos2CompressedImage;
}

export interface FoxgloveLiveCallbacks {
  onStateChange: (state: LiveConnectionState, info?: string) => void;
  onTopics: (topics: TopicChannelInfo[]) => void;
  onFrame: (frame: LiveFrameEvent) => void;
  onPointCloud?: (pc: DecodedRos2PointCloud2) => void;
  onCameraFrame?: (frame: LiveCameraFrameEvent) => void;
  onRawMessage?: (raw: LiveRawMessage) => void;
  onDiagnostic: (entry: DiagnosticLogEntry) => void;
}

interface SubscribedChannelMeta {
  channelId: number;
  topic: string;
  encoding: string;
  schemaName: string;
  msgCount: number;
  windowCount: number;
  windowBytes: number;
}

function classifyTopicKind(topic: string, schemaName: string): TopicChannelInfo['kind'] {
  const s = `${topic} ${schemaName}`.toLowerCase();
  if (s.includes('pointcloud')) return 'pointcloud';
  if (s.includes('image') || s.includes('camera')) return 'image';
  if (s.includes('jointstate') || s.includes('joint_state')) return 'joint_state';
  if (s.includes('action') || s.includes('command')) return 'action';
  if (s.includes('rosout') || s.includes('log') || s.includes('diagnostic')) return 'diagnostics';
  if (s.includes('tf')) return 'tf';
  return 'generic';
}

/**
 * Standard Foxglove WebSocket Protocol (`foxglove.websocket.v1`) live client supporting:
 * - Real ROS 2 OMG CDR binary topics (`JointState`, `PointCloud2`, `CompressedImage`)
 * - JSON telemetry & `/rosout` diagnostic logs
 * - Built-in 30Hz hardware-free simulator fallback
 */
export class FoxgloveLiveClient {
  private ws: WebSocket | null = null;
  private simTimer: number | null = null;
  private statsTimer: number | null = null;
  private subSeq = 1;
  private readonly subToMeta = new Map<number, SubscribedChannelMeta>();
  private topicsSnapshot: TopicChannelInfo[] = [];
  private latestAction: Float32Array | null = null;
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
          message: `已建立 Foxglove WebSocket (v1 + ROS 2 CDR) 连接: ${wsUrl}`,
        });
        this.startTopicStatsTicker();
      };

      ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
          this.handleJsonControlMessage(ev.data);
        } else if (ev.data instanceof ArrayBuffer) {
          this.handleBinaryMessage(ev.data);
        }
      };

      ws.onerror = () => {
        this.callbacks.onStateChange(
          'error',
          `无法连接至 ${wsUrl}（请先运行 make sim-robot 或 ROS 2 foxglove_bridge）`,
        );
      };

      ws.onclose = () => {
        if (this.ws === ws) {
          this.ws = null;
          this.stopTopicStatsTicker();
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
    this.callbacks.onStateChange('simulated', 'sim://panda-rig-01 (30Hz 浏览器内模拟流)');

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

      if (this.callbacks.onRawMessage) {
        const tsNs = BigInt(Math.round(Date.now() * 1_000_000));
        const jsCdr = encodeRos2JointState({
          stampSec: t,
          frameId: 'panda_link0',
          names: [
            'panda_joint1',
            'panda_joint2',
            'panda_joint3',
            'panda_joint4',
            'panda_joint5',
            'panda_joint6',
            'panda_joint7',
            'panda_finger_joint1',
          ],
          positions: Array.from(joints),
        });
        this.callbacks.onRawMessage({
          topic: '/joint_states',
          schemaName: 'sensor_msgs/msg/JointState',
          encoding: 'cdr',
          logTimeNs: tsNs,
          data: jsCdr,
        });
        this.callbacks.onRawMessage({
          topic: '/teleop/action_cmd',
          schemaName: 'episcope_msgs/msg/JointCommand',
          encoding: 'json',
          logTimeNs: tsNs,
          data: new TextEncoder().encode(JSON.stringify({ position: Array.from(action) })),
        });
      }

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

  private startTopicStatsTicker(): void {
    this.stopTopicStatsTicker();
    this.statsTimer = window.setInterval(() => {
      if (this.topicsSnapshot.length === 0) return;
      const updated = this.topicsSnapshot.map((topic) => {
        for (const meta of this.subToMeta.values()) {
          if (`ws-ch-${meta.channelId}` === topic.id) {
            const hz = meta.windowCount;
            const kbps = Number(((meta.windowBytes * 8) / 1000).toFixed(1));
            meta.windowCount = 0;
            meta.windowBytes = 0;
            return {
              ...topic,
              messageCount: meta.msgCount,
              hz,
              bandwidthKbps: kbps,
            };
          }
        }
        return topic;
      });
      this.topicsSnapshot = updated;
      this.callbacks.onTopics(updated);
    }, 1000);
  }

  private stopTopicStatsTicker(): void {
    if (this.statsTimer !== null) {
      window.clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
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
        const topics: TopicChannelInfo[] = [...this.topicsSnapshot];

        for (const ch of msg.channels as Array<Record<string, unknown>>) {
          const channelId = Number(ch.id);
          const topic = String(ch.topic ?? '');
          const schemaName = String(ch.schemaName ?? 'unknown');
          const encoding = String(ch.encoding ?? 'json');

          const subId = this.subSeq++;
          this.subToMeta.set(subId, {
            channelId,
            topic,
            encoding,
            schemaName,
            msgCount: 0,
            windowCount: 0,
            windowBytes: 0,
          });
          subs.push({ id: subId, channelId });

          const idStr = `ws-ch-${channelId}`;
          if (!topics.some((t) => t.id === idStr)) {
            topics.push({
              id: idStr,
              name: topic,
              schemaName,
              encoding,
              messageCount: 0,
              hz: 0,
              bandwidthKbps: 0,
              kind: classifyTopicKind(topic, schemaName),
              fields: [`schema:${schemaName}`, `encoding:${encoding}`],
            });
          }
        }

        this.topicsSnapshot = topics;
        this.callbacks.onTopics(topics);
        if (this.ws && subs.length > 0) {
          this.ws.send(JSON.stringify({ op: 'subscribe', subscriptions: subs }));
        }
      }
    } catch {
      // ignore malformed control JSON
    }
  }

  /**
   * Publicly testable binary Message Data (opcode 0x01) dispatcher for ROS 2 CDR & JSON frames.
   */
  public handleBinaryMessage(buffer: ArrayBuffer): void {
    if (buffer.byteLength < 13) return;
    const view = new DataView(buffer);
    const opcode = view.getUint8(0);
    if (opcode !== 0x01) return; // Message Data opcode

    const subId = view.getUint32(1, true);
    const tsNs = view.getBigUint64(5, true);
    const meta = this.subToMeta.get(subId);
    if (!meta) return;

    const payloadBytes = new Uint8Array(buffer, 13);
    meta.msgCount += 1;
    meta.windowCount += 1;
    meta.windowBytes += payloadBytes.byteLength;

    if (this.callbacks.onRawMessage) {
      this.callbacks.onRawMessage({
        topic: meta.topic,
        schemaName: meta.schemaName,
        encoding: meta.encoding,
        logTimeNs: tsNs > 0n ? tsNs : BigInt(Date.now()) * 1_000_000n,
        data: payloadBytes,
      });
    }

    const t = (performance.now() - this.startPerfMs) / 1000;
    const schemaLower = meta.schemaName.toLowerCase();
    const topicLower = meta.topic.toLowerCase();

    if (meta.encoding === 'cdr') {
      try {
        if (schemaLower.includes('jointstate') || topicLower.includes('joint_state')) {
          const decoded = decodeRos2JointState(payloadBytes);
          const joints = new Float32Array(decoded.positions);
          const action =
            this.latestAction && this.latestAction.length === joints.length
              ? this.latestAction
              : joints;
          this.callbacks.onFrame({ timestampSec: t, joints, action });
        } else if (schemaLower.includes('pointcloud2') || topicLower.includes('point')) {
          const pc = decodeRos2PointCloud2(payloadBytes);
          if (pc.pointCount > 0) {
            this.callbacks.onPointCloud?.(pc);
          }
        } else if (schemaLower.includes('compressedimage') || topicLower.includes('compressed')) {
          const img = decodeRos2CompressedImage(payloadBytes);
          if (img.data.byteLength > 0) {
            this.callbacks.onCameraFrame?.({ topic: meta.topic, image: img });
          }
        }
      } catch {
        // Ignore malformed CDR packets without crashing 30Hz stream
      }
      return;
    }

    if (meta.encoding === 'json') {
      try {
        const obj = JSON.parse(this.decoder.decode(payloadBytes)) as Record<string, unknown>;
        if (schemaLower.includes('log') || topicLower.includes('rosout')) {
          const rawLvl = String(obj.level ?? 'INFO').toUpperCase();
          const level: DiagnosticLogEntry['level'] =
            rawLvl.includes('ERR') || rawLvl === '40'
              ? 'ERROR'
              : rawLvl.includes('WARN') || rawLvl === '30'
                ? 'WARN'
                : 'INFO';
          this.callbacks.onDiagnostic({
            id: `ws-log-${meta.msgCount}-${Date.now()}`,
            timestampSec: Number(t.toFixed(2)),
            level,
            node: String(obj.name ?? meta.topic),
            message: String(obj.msg ?? obj.message ?? ''),
          });
          return;
        }
        if (Array.isArray(obj.position)) {
          const arr = (obj.position as unknown[]).map(Number);
          const vec = new Float32Array(arr);
          if (topicLower.includes('action') || schemaLower.includes('command')) {
            this.latestAction = vec;
          } else {
            this.callbacks.onFrame({
              timestampSec: t,
              joints: vec,
              action: this.latestAction ?? vec,
            });
          }
        }
      } catch {
        // ignore non-JSON payload
      }
    }
  }

  public disconnect(): void {
    if (this.simTimer !== null) {
      window.clearInterval(this.simTimer);
      this.simTimer = null;
    }
    this.stopTopicStatsTicker();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.subToMeta.clear();
    this.topicsSnapshot = [];
    this.latestAction = null;
    this.callbacks.onStateChange('disconnected');
  }
}
