import * as Comlink from 'comlink';
import { parquetMetadataAsync, parquetReadObjects, type AsyncBuffer } from 'hyparquet';
import { parseMcapBytes } from '@/core/McapParser';
import { analyzeSoAEpisode } from '@/core/PrecheckAnalyzer';
import { createRangeAsyncBuffer } from '@/services/rangeAsyncBuffer';
import type {
  EpisodeWorkerApi,
  LocalMcapWorkerResult,
  MockEpisodePreset,
  ParquetLoadRequest,
  SoAEpisodePayload,
} from './types';

export const DEFAULT_PANDA_JOINTS = [
  'panda_joint1',
  'panda_joint2',
  'panda_joint3',
  'panda_joint4',
  'panda_joint5',
  'panda_joint6',
  'panda_joint7',
  'panda_finger_joint1',
];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toNumberArray(val: unknown): number[] {
  if (Array.isArray(val)) return val.map(Number);
  if (ArrayBuffer.isView(val)) return Array.from(val as Float32Array | Float64Array, Number);
  return [];
}

/**
 * Pure function exported for unit testing Transferable & SoA packing directly.
 */
export function buildSyntheticSoA(preset: MockEpisodePreset): SoAEpisodePayload {
  const rand = mulberry32(preset.seed);
  const fps = preset.fps > 0 ? preset.fps : 30;
  const baseDt = 1 / fps;
  const rawFrameCount = Math.max(Math.round(preset.durationSec * fps), 60);
  const jointNames = [...DEFAULT_PANDA_JOINTS];
  const numJoints = jointNames.length;

  // Optionally drop 2 consecutive frames around t=4.20s to create an ~85ms gap
  const dropCenterFrame = Math.floor(4.2 * fps);
  const droppedSet = new Set<number>();
  if (preset.injectAnomalies) {
    droppedSet.add(dropCenterFrame);
    droppedSet.add(dropCenterFrame + 1);
  }

  const keptRawIndices: number[] = [];
  for (let i = 0; i < rawFrameCount; i++) {
    if (!droppedSet.has(i)) {
      keptRawIndices.push(i);
    }
  }

  const numFrames = keptRawIndices.length;
  const timestamps = new Float64Array(numFrames);
  const frameIndices = new Int32Array(numFrames);
  const obsState = new Float32Array(numJoints * numFrames);
  const action = new Float32Array(numJoints * numFrames);

  // Realistic Panda pick-and-place baseline posture
  const basePose = [0.0, -0.45, 0.0, -2.15, 0.0, 1.72, 0.78, 0.036];
  const amp = [0.68, 0.42, 0.35, 0.46, 0.52, 0.38, 0.65, 0.018];
  const freq = [0.22, 0.31, 0.27, 0.25, 0.35, 0.29, 0.33, 0.18];
  const phase = [0.0, 0.6, 1.2, 0.3, 0.9, 1.7, 0.4, 0.0];

  for (let i = 0; i < numFrames; i++) {
    const rawIdx = keptRawIndices[i];
    // Add tiny realistic jitter (±0.8ms), keeping timestamps strictly monotonic
    const jitter = i === 0 ? 0 : (rand() - 0.5) * 0.0016;
    const t = Math.max(i === 0 ? 0 : timestamps[i - 1] + 0.005, rawIdx * baseDt + jitter);
    timestamps[i] = t;
    frameIndices[i] = rawIdx;

    for (let j = 0; j < numJoints; j++) {
      const idx = j * numFrames + i;
      const w = 2 * Math.PI * freq[j];

      if (j === 7) {
        // Gripper open -> grasp -> hold -> release cycle
        const cycle = (t % 10) / 10;
        const cmd = cycle > 0.32 && cycle < 0.72 ? 0.006 : 0.038;
        const lagCmd = ((Math.max(t - 0.05, 0) % 10) / 10);
        const stateVal = lagCmd > 0.32 && lagCmd < 0.72 ? 0.007 : 0.037;
        action[idx] = cmd;
        obsState[idx] = stateVal;
        continue;
      }

      // Smooth pick-and-place trajectory with realistic controller lead on action
      const tLead = t + 0.035;
      const actVal =
        basePose[j] +
        amp[j] * Math.sin(w * tLead + phase[j]) +
        0.12 * amp[j] * Math.cos(2 * w * tLead);
      let obsVal =
        basePose[j] +
        amp[j] * Math.sin(w * t + phase[j]) +
        0.12 * amp[j] * Math.cos(2 * w * t) +
        (rand() - 0.5) * 0.008;

      if (preset.injectAnomalies) {
        // Anomaly 2: Velocity spike on panda_joint3 around t = 9.60s (~6.8 rad/s)
        if (j === 2 && Math.abs(t - 9.6) < 0.055) {
          const sign = t >= 9.6 ? 1 : -1;
          obsVal += sign * 0.24;
        }
        // Anomaly 3: Sustained tracking error on panda_joint5 during t = [13.0, 14.8]s
        if (j === 4 && t >= 13.0 && t <= 14.8) {
          const env = Math.sin(((t - 13.0) / 1.8) * Math.PI);
          obsVal -= 0.39 * Math.max(env, 0.68);
        }
      }

      action[idx] = actVal;
      obsState[idx] = obsVal;
    }
  }

  const durationSec = numFrames > 0 ? timestamps[numFrames - 1] - timestamps[0] : 0;
  const { anomalies, summary } = analyzeSoAEpisode(
    timestamps,
    frameIndices,
    obsState,
    action,
    jointNames,
    fps,
  );

  return {
    episodeId: preset.episodeId,
    episodeCode: preset.episodeCode,
    datasetName: 'episcope/mock_franka_pick_place',
    robotType: 'franka_panda',
    taskName: preset.taskName,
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
}

const workerApi: EpisodeWorkerApi = {
  async parseParquetFromUrl(req: ParquetLoadRequest): Promise<SoAEpisodePayload> {
    const file = await createRangeAsyncBuffer(req.parquetUrl, req.authToken);
    const metadata = await parquetMetadataAsync(file);

    const availableCols = new Set(
      metadata.schema.map((s) => s.name).filter((n): n is string => Boolean(n)),
    );
    const wantedCols = ['timestamp', 'frame_index', 'observation.state', 'action'].filter((c) =>
      availableCols.has(c),
    );

    const rows = await parquetReadObjects({
      file,
      metadata,
      columns: wantedCols.length > 0 ? wantedCols : undefined,
    });

    const numFrames = rows.length;
    const firstState = numFrames > 0 ? toNumberArray(rows[0]['observation.state']) : [];
    const numJoints = Math.max(firstState.length, req.jointNames.length);
    const jointNames =
      req.jointNames.length === numJoints
        ? req.jointNames
        : Array.from({ length: numJoints }, (_, i) => req.jointNames[i] ?? `joint_${i + 1}`);

    const timestamps = new Float64Array(numFrames);
    const frameIndices = new Int32Array(numFrames);
    const obsState = new Float32Array(numJoints * numFrames);
    const action = new Float32Array(numJoints * numFrames);

    const t0 = numFrames > 0 ? Number(rows[0]['timestamp'] ?? 0) : 0;

    for (let i = 0; i < numFrames; i++) {
      const row = rows[i];
      const rawT = Number(row['timestamp'] ?? i / Math.max(req.fps, 1));
      timestamps[i] = rawT - t0;
      frameIndices[i] = Number(row['frame_index'] ?? i);

      const sArr = toNumberArray(row['observation.state']);
      const aArr = toNumberArray(row['action']);
      for (let j = 0; j < numJoints; j++) {
        obsState[j * numFrames + i] = sArr[j] ?? 0;
        action[j * numFrames + i] = aArr[j] ?? sArr[j] ?? 0;
      }
    }

    const durationSec = numFrames > 1 ? timestamps[numFrames - 1] - timestamps[0] : 0;
    const { anomalies, summary } = analyzeSoAEpisode(
      timestamps,
      frameIndices,
      obsState,
      action,
      jointNames,
      req.fps,
      req.precheckConfig,
    );

    const payload: SoAEpisodePayload = {
      episodeId: req.episodeId,
      episodeCode: req.episodeCode,
      datasetName: req.datasetName,
      robotType: req.robotType,
      taskName: req.taskName,
      urdfUrl: req.urdfUrl,
      fps: req.fps,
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

    // ARCHITECTURAL RED LINE: Zero-copy transfer via Transferable Objects
    return Comlink.transfer(payload, [
      payload.timestamps.buffer,
      payload.frameIndices.buffer,
      payload.obsState.buffer,
      payload.action.buffer,
    ]);
  },

  async parseLocalParquetBuffer(
    fileName: string,
    rawBuffer: ArrayBuffer,
  ): Promise<SoAEpisodePayload> {
    const file: AsyncBuffer = {
      byteLength: rawBuffer.byteLength,
      slice: (start: number, end?: number) => rawBuffer.slice(start, end),
    };
    const metadata = await parquetMetadataAsync(file);
    const availableCols = new Set(
      metadata.schema.map((s) => s.name).filter((n): n is string => Boolean(n)),
    );
    const wantedCols = ['timestamp', 'frame_index', 'observation.state', 'action'].filter((c) =>
      availableCols.has(c),
    );
    const rows = await parquetReadObjects({
      file,
      metadata,
      columns: wantedCols.length > 0 ? wantedCols : undefined,
    });

    const numFrames = rows.length;
    const firstState = numFrames > 0 ? toNumberArray(rows[0]['observation.state']) : [];
    const numJoints = Math.max(firstState.length, 1);
    const jointNames = Array.from({ length: numJoints }, (_, i) =>
      i < DEFAULT_PANDA_JOINTS.length ? DEFAULT_PANDA_JOINTS[i] : `joint_${i + 1}`,
    );

    const timestamps = new Float64Array(numFrames);
    const frameIndices = new Int32Array(numFrames);
    const obsState = new Float32Array(numJoints * numFrames);
    const action = new Float32Array(numJoints * numFrames);
    const t0 = numFrames > 0 ? Number(rows[0]['timestamp'] ?? 0) : 0;

    for (let i = 0; i < numFrames; i++) {
      const row = rows[i];
      timestamps[i] = Number(row['timestamp'] ?? i / 30) - t0;
      frameIndices[i] = Number(row['frame_index'] ?? i);
      const sArr = toNumberArray(row['observation.state']);
      const aArr = toNumberArray(row['action']);
      for (let j = 0; j < numJoints; j++) {
        obsState[j * numFrames + i] = sArr[j] ?? 0;
        action[j * numFrames + i] = aArr[j] ?? sArr[j] ?? 0;
      }
    }

    const durationSec = numFrames > 1 ? timestamps[numFrames - 1] - timestamps[0] : 0;
    const fps = durationSec > 0 && numFrames > 1 ? Math.round((numFrames - 1) / durationSec) : 30;
    const { anomalies, summary } = analyzeSoAEpisode(
      timestamps,
      frameIndices,
      obsState,
      action,
      jointNames,
      fps,
    );

    const cleanCode = fileName.replace(/\.parquet$/i, '').slice(0, 32);
    const payload: SoAEpisodePayload = {
      episodeId: `local-pq-${Date.now()}`,
      episodeCode: cleanCode,
      datasetName: 'local/parquet-file',
      robotType: 'franka_panda',
      taskName: `本地 Parquet 文件 (${fileName})`,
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

    return Comlink.transfer(payload, [
      payload.timestamps.buffer,
      payload.frameIndices.buffer,
      payload.obsState.buffer,
      payload.action.buffer,
    ]);
  },

  async parseLocalMcapBuffer(
    fileName: string,
    rawBuffer: ArrayBuffer,
  ): Promise<LocalMcapWorkerResult> {
    const parsed = parseMcapBytes(fileName, rawBuffer);
    const transfers: Transferable[] = [
      parsed.payload.timestamps.buffer,
      parsed.payload.frameIndices.buffer,
      parsed.payload.obsState.buffer,
      parsed.payload.action.buffer,
    ];
    if (parsed.pointCloud?.xyz) {
      transfers.push(parsed.pointCloud.xyz.buffer);
    }
    if (parsed.pointCloud?.rgb) {
      transfers.push(parsed.pointCloud.rgb.buffer);
    }
    return Comlink.transfer(parsed, transfers);
  },

  async generateMockEpisode(preset: MockEpisodePreset): Promise<SoAEpisodePayload> {
    const payload = buildSyntheticSoA(preset);
    return Comlink.transfer(payload, [
      payload.timestamps.buffer,
      payload.frameIndices.buffer,
      payload.obsState.buffer,
      payload.action.buffer,
    ]);
  },
};

// Expose only when running inside a Web Worker context (allows clean Vitest imports)
if (typeof self !== 'undefined' && typeof (self as DedicatedWorkerGlobalScope).postMessage === 'function') {
  Comlink.expose(workerApi);
}
