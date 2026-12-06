import type { TimelineBuffer } from '@/core/TimelineBuffer';

export type DataSourceOrigin =
  | 'cloud_api'
  | 'local_parquet'
  | 'local_mcap'
  | 'live_websocket'
  | 'offline_mock';

export type TopicKind =
  | 'joint_state'
  | 'action'
  | 'tf'
  | 'pointcloud'
  | 'image'
  | 'diagnostics'
  | 'generic';

export interface TopicChannelInfo {
  id: string;
  name: string;
  schemaName: string;
  encoding: string;
  messageCount: number;
  hz: number;
  bandwidthKbps: number;
  kind: TopicKind;
  fields: string[];
}

export type DiagnosticLevel = 'INFO' | 'WARN' | 'ERROR';

export interface DiagnosticLogEntry {
  id: string;
  timestampSec: number;
  level: DiagnosticLevel;
  node: string;
  message: string;
  jointName?: string | null;
}

/**
 * Synthesizes Foxglove-standard Topic / Channel descriptors from any loaded Episode buffer,
 * or merges with native MCAP/WebSocket channels.
 */
export function buildDefaultTopicsForBuffer(
  buffer: TimelineBuffer,
  videoUrls: Record<string, string>,
  extraTopics?: TopicChannelInfo[],
): TopicChannelInfo[] {
  const n = buffer.numFrames;
  const j = buffer.numJoints;
  const fps = buffer.payload.fps || 30;
  const jointFields = buffer.payload.jointNames.map((name, idx) => `obs[${idx}] (${name})`);
  const actFields = buffer.payload.jointNames.map((name, idx) => `act[${idx}] (${name})`);

  const topics: TopicChannelInfo[] = [
    {
      id: 'topic-obs-state',
      name: '/observation/state',
      schemaName: 'sensor_msgs/msg/JointState',
      encoding: 'parquet/soa-f32',
      messageCount: n,
      hz: Number(fps.toFixed(1)),
      bandwidthKbps: Number(((j * 4 * fps * 8) / 1000).toFixed(1)),
      kind: 'joint_state',
      fields: jointFields,
    },
    {
      id: 'topic-action',
      name: '/action',
      schemaName: 'episcope_msgs/msg/JointCommand',
      encoding: 'parquet/soa-f32',
      messageCount: n,
      hz: Number(fps.toFixed(1)),
      bandwidthKbps: Number(((j * 4 * fps * 8) / 1000).toFixed(1)),
      kind: 'action',
      fields: actFields,
    },
    {
      id: 'topic-tf',
      name: '/tf',
      schemaName: 'tf2_msgs/msg/TFMessage',
      encoding: 'urdf/fk-live',
      messageCount: n,
      hz: Number(fps.toFixed(1)),
      bandwidthKbps: Number(((10 * 56 * fps * 8) / 1000).toFixed(1)),
      kind: 'tf',
      fields: ['panda_link0 -> panda_link7', 'panda_hand -> panda_eef'],
    },
    {
      id: 'topic-pointcloud',
      name: '/sensors/rgbd/points',
      schemaName: 'sensor_msgs/msg/PointCloud2',
      encoding: 'xyz-rgb-f32',
      messageCount: Math.max(Math.round(n / 3), 1),
      hz: Number((fps / 3).toFixed(1)),
      bandwidthKbps: 1420.0,
      kind: 'pointcloud',
      fields: ['x (float32)', 'y (float32)', 'z (float32)', 'rgb (uint24)'],
    },
    {
      id: 'topic-diagnostics',
      name: '/diagnostics',
      schemaName: 'diagnostic_msgs/msg/DiagnosticArray',
      encoding: 'json',
      messageCount: buffer.payload.anomalies.length + 2,
      hz: Number(((buffer.payload.anomalies.length + 2) / Math.max(buffer.payload.durationSec, 1)).toFixed(2)),
      bandwidthKbps: 1.8,
      kind: 'diagnostics',
      fields: ['level', 'node', 'message', 'metric_value'],
    },
  ];

  const camKeys = Object.keys(videoUrls).length > 0 ? Object.keys(videoUrls) : ['top', 'wrist'];
  for (const cam of camKeys) {
    topics.push({
      id: `topic-cam-${cam}`,
      name: `/camera/${cam}/compressed`,
      schemaName: 'sensor_msgs/msg/CompressedImage',
      encoding: 'h264/mp4-range',
      messageCount: n,
      hz: Number(fps.toFixed(1)),
      bandwidthKbps: 2400.0,
      kind: 'image',
      fields: ['width', 'height', 'format (h264)', 'pts_sec'],
    });
  }

  if (extraTopics && extraTopics.length > 0) {
    const existingNames = new Set(topics.map((t) => t.name));
    for (const et of extraTopics) {
      if (!existingNames.has(et.name)) {
        topics.push(et);
      }
    }
  }

  return topics;
}

/**
 * Generates structured diagnostic log stream from precheck anomalies & lifecycle milestones.
 */
export function buildDiagnosticsFromBuffer(
  buffer: TimelineBuffer,
  extraLogs?: DiagnosticLogEntry[],
): DiagnosticLogEntry[] {
  const logs: DiagnosticLogEntry[] = [
    {
      id: 'diag-boot-0',
      timestampSec: 0,
      level: 'INFO',
      node: '/episcope/ingest',
      message: `轨迹 ${buffer.payload.episodeCode} 加载完成：${buffer.numFrames} 帧 @ ${buffer.payload.fps}Hz，共 ${buffer.numJoints} 关节通道`,
    },
    {
      id: 'diag-precheck-0',
      timestampSec: 0.01,
      level: buffer.payload.anomalies.length > 0 ? 'WARN' : 'INFO',
      node: '/episcope/precheck',
      message: `自动预检完成：掉帧 ${buffer.payload.precheckSummary.dropFrameCount}、速度突变 ${buffer.payload.precheckSummary.velocitySpikeCount}、全局跟踪 RMSE ${buffer.payload.precheckSummary.trackingRmse.toFixed(4)} rad`,
    },
  ];

  for (const ann of buffer.payload.anomalies) {
    logs.push({
      id: `diag-${ann.id}`,
      timestampSec: ann.startTimeSec,
      level: ann.severity === 'critical' ? 'ERROR' : ann.severity === 'warning' ? 'WARN' : 'INFO',
      node: ann.source === 'human' ? '/qa/reviewer' : `/precheck/${ann.category}`,
      message: ann.comment,
      jointName: ann.jointName,
    });
  }

  if (extraLogs && extraLogs.length > 0) {
    logs.push(...extraLogs);
  }

  return logs.sort((a, b) => a.timestampSec - b.timestampSec);
}
