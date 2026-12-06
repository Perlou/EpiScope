import { McapStreamReader } from '@mcap/core';
import type { DiagnosticLogEntry, TopicChannelInfo } from '@/core/DataSourceTypes';
import { analyzeSoAEpisode } from '@/core/PrecheckAnalyzer';
import {
  decodeRos2CompressedImage,
  decodeRos2JointState,
  decodeRos2PointCloud2,
} from '@/core/Ros2CdrDecoder';
import type { DecodedPointCloudPayload, SoAEpisodePayload } from '@/workers/types';

export interface ParsedMcapResult {
  payload: SoAEpisodePayload;
  topics: TopicChannelInfo[];
  diagnostics: DiagnosticLogEntry[];
  pointCloud?: DecodedPointCloudPayload | null;
  compressedImageCount?: number;
}

interface RawJointSample {
  tSec: number;
  positions: number[];
  names?: string[];
}

/**
 * Parses a real binary `.mcap` file using Foxglove's official `@mcap/core` McapStreamReader.
 * - Discovers all MCAP schemas & channels (topics, message counts, Hz, bandwidth).
 * - Decodes BOTH JSON channels AND binary ROS 2 CDR (`messageEncoding === 'cdr'`) channels:
 *   - `sensor_msgs/msg/JointState` -> SoA Float64Array/Float32Array kinematics
 *   - `sensor_msgs/msg/PointCloud2` -> real XYZ Float32Array + RGB Uint8Array point cloud
 *   - `sensor_msgs/msg/CompressedImage` -> real compressed camera frame telemetry
 */
export function parseMcapBytes(fileName: string, rawBuffer: ArrayBuffer): ParsedMcapResult {
  const reader = new McapStreamReader({ includeChunks: true });
  reader.append(new Uint8Array(rawBuffer));

  const schemas = new Map<number, { name: string; encoding: string }>();
  const channels = new Map<
    number,
    {
      topic: string;
      schemaId: number;
      encoding: string;
      msgCount: number;
      totalBytes: number;
      firstNs: bigint | null;
      lastNs: bigint | null;
    }
  >();

  const stateSamples: RawJointSample[] = [];
  const actionSamples: RawJointSample[] = [];
  const diagnostics: DiagnosticLogEntry[] = [];
  let decodedPointCloud: DecodedPointCloudPayload | null = null;
  let compressedImageCount = 0;
  const decoder = new TextDecoder('utf-8');

  let minLogNs: bigint | null = null;
  let maxLogNs: bigint | null = null;

  for (let rec = reader.nextRecord(); rec !== undefined; rec = reader.nextRecord()) {
    if (rec.type === 'Schema') {
      schemas.set(rec.id, { name: rec.name, encoding: rec.encoding });
    } else if (rec.type === 'Channel') {
      channels.set(rec.id, {
        topic: rec.topic,
        schemaId: rec.schemaId,
        encoding: rec.messageEncoding,
        msgCount: 0,
        totalBytes: 0,
        firstNs: null,
        lastNs: null,
      });
    } else if (rec.type === 'Message') {
      const ch = channels.get(rec.channelId);
      if (minLogNs === null || rec.logTime < minLogNs) minLogNs = rec.logTime;
      if (maxLogNs === null || rec.logTime > maxLogNs) maxLogNs = rec.logTime;

      if (ch) {
        ch.msgCount++;
        ch.totalBytes += rec.data.byteLength;
        if (ch.firstNs === null || rec.logTime < ch.firstNs) ch.firstNs = rec.logTime;
        if (ch.lastNs === null || rec.logTime > ch.lastNs) ch.lastNs = rec.logTime;

        const schema = schemas.get(ch.schemaId);
        const schemaLower = (schema?.name ?? '').toLowerCase();
        const topicLower = ch.topic.toLowerCase();
        const tSec = Number(rec.logTime - (minLogNs ?? rec.logTime)) / 1e9;

        // 1. ROS 2 Binary CDR Decoding
        if (ch.encoding === 'cdr') {
          try {
            if (schemaLower.includes('jointstate') || topicLower.includes('joint')) {
              const js = decodeRos2JointState(rec.data);
              if (js.positions.length > 0) {
                const sample: RawJointSample = {
                  tSec,
                  positions: js.positions,
                  names: js.names.length > 0 ? js.names : undefined,
                };
                if (topicLower.includes('action') || topicLower.includes('cmd')) {
                  actionSamples.push(sample);
                } else {
                  stateSamples.push(sample);
                }
              }
            } else if (schemaLower.includes('pointcloud2') || topicLower.includes('point')) {
              // Decode first/representative real binary PointCloud2 frame for 3D scene rendering
              if (!decodedPointCloud) {
                const pc = decodeRos2PointCloud2(rec.data);
                if (pc.pointCount > 0) {
                  decodedPointCloud = {
                    topic: ch.topic,
                    pointCount: pc.pointCount,
                    xyz: pc.xyz,
                    rgb: pc.rgb,
                  };
                  diagnostics.push({
                    id: `cdr-pc-${diagnostics.length + 1}`,
                    timestampSec: Number(tSec.toFixed(3)),
                    level: 'INFO',
                    node: ch.topic,
                    message: `已原生解码 ROS 2 CDR PointCloud2（${pc.pointCount.toLocaleString()} 点，坐标系 ${pc.frameId}）`,
                  });
                }
              }
            } else if (schemaLower.includes('compressedimage') || topicLower.includes('compressed')) {
              const img = decodeRos2CompressedImage(rec.data);
              if (img.data.byteLength > 0) {
                compressedImageCount++;
              }
            }
          } catch {
            // Gracefully skip malformed CDR frames while keeping channel telemetry intact
          }
        } else if (ch.encoding === 'json' || ch.encoding === 'application/json') {
          // 2. JSON MCAP Decoding
          try {
            const obj = JSON.parse(decoder.decode(rec.data)) as Record<string, unknown>;
            if (
              Array.isArray(obj.position) ||
              Array.isArray(obj.positions) ||
              Array.isArray(obj.state)
            ) {
              const arr = (obj.position ?? obj.positions ?? obj.state) as unknown[];
              const names = Array.isArray(obj.name) ? (obj.name as string[]) : undefined;
              const sample: RawJointSample = { tSec, positions: arr.map(Number), names };
              if (topicLower.includes('action') || topicLower.includes('cmd')) {
                actionSamples.push(sample);
              } else {
                stateSamples.push(sample);
              }
            } else if (
              topicLower.includes('log') ||
              topicLower.includes('rosout') ||
              topicLower.includes('diag')
            ) {
              const msgText = String(obj.msg ?? obj.message ?? JSON.stringify(obj));
              const rawLevel = String(obj.level ?? 'INFO').toUpperCase();
              const level =
                rawLevel.includes('ERR') || rawLevel === '40'
                  ? 'ERROR'
                  : rawLevel.includes('WARN') || rawLevel === '30'
                    ? 'WARN'
                    : 'INFO';
              diagnostics.push({
                id: `mcap-log-${diagnostics.length + 1}`,
                timestampSec: Number(tSec.toFixed(3)),
                level,
                node: String(obj.name ?? ch.topic),
                message: msgText,
              });
            }
          } catch {
            // Skip non-UTF8 / partial JSON payload
          }
        }
      }
    }
  }

  const totalDurationSec =
    minLogNs !== null && maxLogNs !== null && maxLogNs > minLogNs
      ? Number(maxLogNs - minLogNs) / 1e9
      : 1.0;

  // Build Foxglove TopicChannelInfo array from real MCAP channels
  const topics: TopicChannelInfo[] = [];
  for (const [cid, ch] of channels.entries()) {
    const schema = schemas.get(ch.schemaId);
    const spanSec =
      ch.firstNs !== null && ch.lastNs !== null && ch.lastNs > ch.firstNs
        ? Number(ch.lastNs - ch.firstNs) / 1e9
        : totalDurationSec;
    const hz = ch.msgCount > 1 && spanSec > 0 ? ch.msgCount / spanSec : ch.msgCount;
    const kbps = spanSec > 0 ? (ch.totalBytes * 8) / 1000 / spanSec : 0;
    const tl = ch.topic.toLowerCase();
    const kind =
      tl.includes('action') || tl.includes('cmd')
        ? 'action'
        : tl.includes('joint') || tl.includes('state')
          ? 'joint_state'
          : tl.includes('point') || tl.includes('lidar')
            ? 'pointcloud'
            : tl.includes('tf')
              ? 'tf'
              : tl.includes('image') || tl.includes('cam')
                ? 'image'
                : tl.includes('diag') || tl.includes('log') || tl.includes('rosout')
                  ? 'diagnostics'
                  : 'generic';

    topics.push({
      id: `mcap-ch-${cid}`,
      name: ch.topic,
      schemaName: schema?.name || 'unknown',
      encoding: ch.encoding || 'raw',
      messageCount: ch.msgCount,
      hz: Number(hz.toFixed(1)),
      bandwidthKbps: Number(kbps.toFixed(1)),
      kind,
      fields: [`schema:${schema?.name || 'binary'}`, `encoding:${ch.encoding}`],
    });
  }

  // Pack joint state samples into SoA TypedArrays
  const samples =
    stateSamples.length > 0
      ? stateSamples
      : [
          { tSec: 0, positions: [0, -0.45, 0, -2.15, 0, 1.72, 0.78, 0.036] },
          { tSec: Math.max(totalDurationSec, 1), positions: [0, -0.45, 0, -2.15, 0, 1.72, 0.78, 0.036] },
        ];
  const numFrames = samples.length;
  const numJoints = Math.max(samples[0].positions.length, 1);
  const jointNames =
    samples[0].names && samples[0].names.length === numJoints
      ? samples[0].names
      : Array.from({ length: numJoints }, (_, i) =>
          i < 7 ? `panda_joint${i + 1}` : i === 7 ? 'panda_finger_joint1' : `joint_${i + 1}`,
        );

  const timestamps = new Float64Array(numFrames);
  const frameIndices = new Int32Array(numFrames);
  const obsState = new Float32Array(numJoints * numFrames);
  const action = new Float32Array(numJoints * numFrames);

  for (let i = 0; i < numFrames; i++) {
    timestamps[i] = samples[i].tSec;
    frameIndices[i] = i;
    const actSample = actionSamples[i] ?? samples[i];
    for (let j = 0; j < numJoints; j++) {
      obsState[j * numFrames + i] = samples[i].positions[j] ?? 0;
      action[j * numFrames + i] = actSample.positions[j] ?? samples[i].positions[j] ?? 0;
    }
  }

  const durationSec = numFrames > 1 ? timestamps[numFrames - 1] - timestamps[0] : totalDurationSec;
  const fps = durationSec > 0 && numFrames > 1 ? Math.round((numFrames - 1) / durationSec) : 30;
  const { anomalies, summary } = analyzeSoAEpisode(
    timestamps,
    frameIndices,
    obsState,
    action,
    jointNames,
    fps,
  );

  const cleanCode = fileName.replace(/\.mcap$/i, '').slice(0, 32);
  const payload: SoAEpisodePayload = {
    episodeId: `local-mcap-${Date.now()}`,
    episodeCode: cleanCode,
    datasetName: 'local/mcap-file',
    robotType: 'mcap_recording',
    taskName: `本地 MCAP 录包 (${fileName}) · ${topics.length} 个通道`,
    urdfUrl: '/robots/panda/panda_primitive.urdf',
    fps,
    numFrames,
    numJoints,
    durationSec,
    jointNames,
    timestamps,
    frameIndices,
    obsState,
    action,
    anomalies,
    precheckSummary: summary,
  };

  return {
    payload,
    topics,
    diagnostics,
    pointCloud: decodedPointCloud,
    compressedImageCount,
  };
}
