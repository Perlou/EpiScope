import * as Comlink from 'comlink';
import { McapWriter } from '@mcap/core';
import { create } from 'zustand';
import {
  buildDefaultTopicsForBuffer,
  buildDiagnosticsFromBuffer,
  type DataSourceOrigin,
  type DiagnosticLogEntry,
  type TopicChannelInfo,
} from '@/core/DataSourceTypes';
import {
  FoxgloveLiveClient,
  type LiveCameraFrameEvent,
  type LiveConnectionState,
} from '@/core/FoxgloveLiveClient';
import type { DecodedRos2PointCloud2 } from '@/core/Ros2CdrDecoder';
import { masterClock } from '@/core/MasterClock';
import type { PointCloudColorMode } from '@/core/PointCloudLayer';
import { encodeRos2JointState, encodeRos2PointCloud2 } from '@/core/Ros2CdrDecoder';
import { TimelineBuffer } from '@/core/TimelineBuffer';
import { useEpisodeStore } from '@/store/useEpisodeStore';
import type { DecodedPointCloudPayload } from '@/workers/types';
import { getEpisodeWorker } from '@/workers/workerClient';

interface StudioStoreState {
  dataSourceOrigin: DataSourceOrigin;
  sourceLabel: string;
  topics: TopicChannelInfo[];
  diagnostics: DiagnosticLogEntry[];
  selectedTopicName: string;

  // Foxglove-style Plot custom math expressions
  customExpressions: string[];

  // 3D Layer Controls
  showPointCloud: boolean;
  pointCloudColorMode: PointCloudColorMode;
  decodedPointCloud: DecodedPointCloudPayload | null;
  showTfTree: boolean;
  localMeshUrls: Record<string, string>;

  // Live WebSocket state
  liveState: LiveConnectionState;
  liveInfo: string;
  liveUrl: string;

  // Modals & Drag-Drop state
  showOpenSourceModal: boolean;
  isDragOver: boolean;
  openingLocal: boolean;
  localOpenError: string | null;

  // Actions
  syncFromActiveBuffer: (
    origin: DataSourceOrigin,
    label: string,
    extraTopics?: TopicChannelInfo[],
    extraDiagnostics?: DiagnosticLogEntry[],
  ) => void;
  setSelectedTopicName: (topic: string) => void;
  addCustomExpression: (expr: string) => void;
  removeCustomExpression: (expr: string) => void;
  setShowPointCloud: (show: boolean) => void;
  setPointCloudColorMode: (mode: PointCloudColorMode) => void;
  setShowTfTree: (show: boolean) => void;
  setShowOpenSourceModal: (show: boolean) => void;
  setIsDragOver: (over: boolean) => void;

  openLocalFiles: (files: FileList | File[]) => Promise<void>;
  openSampleMcapRecording: () => Promise<void>;
  connectFoxgloveWs: (url: string) => void;
  startSimulatedLive: () => void;
  disconnectLive: () => void;
}

let liveClient: FoxgloveLiveClient | null = null;
const liveSubscribers = new Set<(joints: Float32Array, timestampSec: number) => void>();
const livePointCloudSubscribers = new Set<(pc: DecodedRos2PointCloud2) => void>();
const liveCameraSubscribers = new Set<(frame: LiveCameraFrameEvent) => void>();

export function subscribeLiveJointPose(
  fn: (joints: Float32Array, timestampSec: number) => void,
): () => void {
  liveSubscribers.add(fn);
  return () => liveSubscribers.delete(fn);
}

export function subscribeLivePointCloud(
  fn: (pc: DecodedRos2PointCloud2) => void,
): () => void {
  livePointCloudSubscribers.add(fn);
  return () => livePointCloudSubscribers.delete(fn);
}

export function subscribeLiveCameraFrame(
  fn: (frame: LiveCameraFrameEvent) => void,
): () => void {
  liveCameraSubscribers.add(fn);
  return () => liveCameraSubscribers.delete(fn);
}

function getOrCreateLiveClient(): FoxgloveLiveClient {
  if (!liveClient) {
    liveClient = new FoxgloveLiveClient({
      onStateChange: (state, info) => {
        useStudioStore.setState({
          liveState: state,
          liveInfo: info ?? '',
          ...(state === 'connected' || state === 'simulated'
            ? {
                dataSourceOrigin: 'live_websocket',
                sourceLabel: info || 'Foxglove WebSocket 实时流',
              }
            : {}),
        });
      },
      onTopics: (topics) => {
        useStudioStore.setState({ topics });
      },
      onFrame: (frame) => {
        for (const fn of liveSubscribers) {
          fn(frame.joints, frame.timestampSec);
        }
      },
      onPointCloud: (pc) => {
        if (!useStudioStore.getState().showPointCloud) {
          useStudioStore.setState({ showPointCloud: true });
        }
        for (const fn of livePointCloudSubscribers) {
          fn(pc);
        }
      },
      onCameraFrame: (frame) => {
        for (const fn of liveCameraSubscribers) {
          fn(frame);
        }
      },
      onDiagnostic: (entry) => {
        useStudioStore.setState((s) => ({
          diagnostics: [...s.diagnostics.slice(-199), entry],
        }));
      },
    });
  }
  return liveClient;
}

/**
 * Generates a real binary `.mcap` recording in memory using Foxglove's official `McapWriter`
 * so users can immediately test native MCAP binary decoding without hunting for a sample file.
 */
async function buildRealSampleMcapArrayBuffer(): Promise<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  let totalLen = 0;

  const writer = new McapWriter({
    writable: {
      position: () => BigInt(totalLen),
      write: async (slice: Uint8Array) => {
        const copy = new Uint8Array(slice.byteLength);
        copy.set(slice);
        chunks.push(copy);
        totalLen += copy.byteLength;
      },
    },
    useStatistics: true,
    useSummaryOffsets: true,
  });

  await writer.start({ profile: 'ros2', library: 'EpiScope-McapWriter-2.0' });
  const enc = new TextEncoder();

  const jointSchemaId = await writer.registerSchema({
    name: 'sensor_msgs/msg/JointState',
    encoding: 'ros2msg',
    data: enc.encode('std_msgs/Header header\nstring[] name\nfloat64[] position\nfloat64[] velocity\nfloat64[] effort\n'),
  });
  const pcSchemaId = await writer.registerSchema({
    name: 'sensor_msgs/msg/PointCloud2',
    encoding: 'ros2msg',
    data: enc.encode('std_msgs/Header header\nuint32 height\nuint32 width\nsensor_msgs/PointField[] fields\nbool is_bigendian\nuint32 point_step\nuint32 row_step\nuint8[] data\nbool is_dense\n'),
  });
  const logSchemaId = await writer.registerSchema({
    name: 'rcl_interfaces/msg/Log',
    encoding: 'jsonschema',
    data: enc.encode(JSON.stringify({ type: 'object' })),
  });

  const obsCh = await writer.registerChannel({
    schemaId: jointSchemaId,
    topic: '/observation/state',
    messageEncoding: 'cdr',
    metadata: new Map(),
  });
  const actCh = await writer.registerChannel({
    schemaId: jointSchemaId,
    topic: '/action',
    messageEncoding: 'cdr',
    metadata: new Map(),
  });
  const pcCh = await writer.registerChannel({
    schemaId: pcSchemaId,
    topic: '/camera/depth/points',
    messageEncoding: 'cdr',
    metadata: new Map(),
  });
  const logCh = await writer.registerChannel({
    schemaId: logSchemaId,
    topic: '/rosout',
    messageEncoding: 'json',
    metadata: new Map(),
  });

  const jointNames = [
    'panda_joint1',
    'panda_joint2',
    'panda_joint3',
    'panda_joint4',
    'panda_joint5',
    'panda_joint6',
    'panda_joint7',
    'panda_finger_joint1',
  ];
  const basePose = [0.0, -0.45, 0.0, -2.15, 0.0, 1.72, 0.78, 0.036];
  const baseNs = BigInt(1700000000) * BigInt(1_000_000_000);

  const fps = 30;
  const totalFrames = 360; // 12s
  for (let i = 0; i < totalFrames; i++) {
    if (i === 120 || i === 121) continue; // Inject 1 real frame drop at 4.0s
    const t = i / fps;
    const ns = baseNs + BigInt(Math.round(t * 1e9));

    const obsPos = basePose.map((b, j) => {
      if (j === 7) return t > 4 && t < 8 ? 0.008 : 0.036;
      let v = b + 0.45 * Math.sin((1.1 + j * 0.25) * t);
      if (j === 2 && Math.abs(t - 7.5) < 0.05) v += t >= 7.5 ? 0.26 : -0.26;
      if (j === 4 && t >= 9.0 && t <= 10.4) v -= 0.36;
      return Number(v.toFixed(4));
    });
    const actPos = basePose.map((b, j) => {
      if (j === 7) return t > 3.95 && t < 7.95 ? 0.008 : 0.036;
      return Number((b + 0.45 * Math.sin((1.1 + j * 0.25) * (t + 0.03))).toFixed(4));
    });

    await writer.addMessage({
      channelId: obsCh,
      sequence: i,
      logTime: ns,
      publishTime: ns,
      data: encodeRos2JointState({ stampSec: t, names: jointNames, positions: obsPos }),
    });
    await writer.addMessage({
      channelId: actCh,
      sequence: i,
      logTime: ns,
      publishTime: ns,
      data: encodeRos2JointState({ stampSec: t, names: jointNames, positions: actPos }),
    });

    // Write a genuine binary ROS 2 CDR PointCloud2 frame (4,800 XYZ+RGB points) at t=0
    if (i === 0) {
      const ptCount = 4800;
      const xyz = new Float32Array(ptCount * 3);
      const rgb = new Uint8Array(ptCount * 3);
      for (let p = 0; p < ptCount; p++) {
        const gx = (p % 80) / 79;
        const gy = Math.floor(p / 80) / 59;
        const x = 0.2 + gx * 0.62;
        const y = -0.38 + gy * 0.76;
        const inCube = Math.abs(x - 0.46) < 0.055 && Math.abs(y) < 0.055;
        const inBin = Math.abs(x - 0.52) < 0.09 && Math.abs(y - 0.22) < 0.09;
        const z = inCube ? 0.095 : inBin ? 0.065 : 0.008 + Math.sin(gx * 8) * 0.003;
        xyz[p * 3] = x;
        xyz[p * 3 + 1] = y;
        xyz[p * 3 + 2] = z;
        rgb[p * 3] = inCube ? 249 : inBin ? 56 : 139;
        rgb[p * 3 + 1] = inCube ? 115 : inBin ? 189 : 92;
        rgb[p * 3 + 2] = inCube ? 22 : inBin ? 248 : 246;
      }
      await writer.addMessage({
        channelId: pcCh,
        sequence: 0,
        logTime: ns,
        publishTime: ns,
        data: encodeRos2PointCloud2({
          stampSec: t,
          frameId: 'panda_link0',
          xyz,
          rgb,
        }),
      });
    }

    if (i === 0 || i === 225 || i === 275) {
      const msg =
        i === 0
          ? 'MCAP 录包采集启动：franka_panda_driver 初始化完成'
          : i === 225
            ? '警告：panda_joint3 伺服扭矩尖峰，角速度超过阈值'
            : '告警：panda_joint5 跟踪误差持续偏高，建议复核控制器增益';
      const level = i === 0 ? 'INFO' : i === 225 ? 'ERROR' : 'WARN';
      await writer.addMessage({
        channelId: logCh,
        sequence: i,
        logTime: ns,
        publishTime: ns,
        data: enc.encode(JSON.stringify({ level, name: '/franka_driver', msg })),
      });
    }
  }

  await writer.end();

  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged.buffer;
}

export const useStudioStore = create<StudioStoreState>((set, get) => ({
  dataSourceOrigin: 'offline_mock',
  sourceLabel: '离线 SoA 模式',
  topics: [],
  diagnostics: [],
  selectedTopicName: '/observation/state',

  customExpressions: [],

  showPointCloud: false,
  pointCloudColorMode: 'height',
  decodedPointCloud: null,
  showTfTree: false,
  localMeshUrls: {},

  liveState: 'disconnected',
  liveInfo: '',
  liveUrl: 'ws://127.0.0.1:8765',

  showOpenSourceModal: false,
  isDragOver: false,
  openingLocal: false,
  localOpenError: null,

  syncFromActiveBuffer: (origin, label, extraTopics, extraDiagnostics) => {
    const buf = masterClock.getBuffer();
    if (!buf) return;
    const epMeta = useEpisodeStore.getState().activeMeta;
    const topics = buildDefaultTopicsForBuffer(buf, epMeta?.videoUrls ?? {}, extraTopics);
    const diagnostics = buildDiagnosticsFromBuffer(buf, extraDiagnostics);
    set({
      dataSourceOrigin: origin,
      sourceLabel: label,
      topics,
      diagnostics,
      selectedTopicName: topics[0]?.name ?? '/observation/state',
    });
  },

  setSelectedTopicName: (topic) => set({ selectedTopicName: topic }),

  addCustomExpression: (expr) => {
    const clean = expr.trim();
    if (!clean) return;
    set((s) => ({
      customExpressions: s.customExpressions.includes(clean)
        ? s.customExpressions
        : [...s.customExpressions, clean],
    }));
  },

  removeCustomExpression: (expr) =>
    set((s) => ({
      customExpressions: s.customExpressions.filter((e) => e !== expr),
    })),

  setShowPointCloud: (showPointCloud) => set({ showPointCloud }),
  setPointCloudColorMode: (pointCloudColorMode) => set({ pointCloudColorMode }),
  setShowTfTree: (showTfTree) => set({ showTfTree }),
  setShowOpenSourceModal: (showOpenSourceModal) =>
    set({ showOpenSourceModal, localOpenError: null }),
  setIsDragOver: (isDragOver) => set({ isDragOver }),

  openLocalFiles: async (fileList) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    get().disconnectLive();
    set({ openingLocal: true, localOpenError: null });

    try {
      const mcapFile = files.find((f) => f.name.toLowerCase().endsWith('.mcap'));
      const parquetFile = files.find((f) => f.name.toLowerCase().endsWith('.parquet'));
      const urdfFile = files.find((f) => f.name.toLowerCase().endsWith('.urdf'));
      const stlFiles = files.filter((f) => f.name.toLowerCase().endsWith('.stl'));
      const videoFiles = files.filter((f) => /\.(mp4|webm)$/i.test(f.name));

      // Register local STL blob URLs if provided
      const nextMeshes = { ...get().localMeshUrls };
      for (const stl of stlFiles) {
        nextMeshes[stl.name] = URL.createObjectURL(stl);
      }

      const localVideoUrls: Record<string, string> = {};
      videoFiles.forEach((vf, idx) => {
        const key = idx === 0 ? 'top' : idx === 1 ? 'wrist' : `cam_${idx + 1}`;
        localVideoUrls[key] = URL.createObjectURL(vf);
      });

      const localUrdfUrl = urdfFile ? URL.createObjectURL(urdfFile) : null;
      const worker = getEpisodeWorker();

      if (mcapFile) {
        const ab = await mcapFile.arrayBuffer();
        const result = await worker.parseLocalMcapBuffer(mcapFile.name, Comlink.transfer(ab, [ab]));
        if (localUrdfUrl) result.payload.urdfUrl = localUrdfUrl;
        const buffer = new TimelineBuffer(result.payload);
        masterClock.loadBuffer(buffer, 0);

        useEpisodeStore.setState((s) => ({
          activeEpisodeId: result.payload.episodeId,
          activeMeta: {
            episodeId: result.payload.episodeId,
            episodeCode: result.payload.episodeCode,
            datasetName: result.payload.datasetName,
            robotType: result.payload.robotType,
            taskName: result.payload.taskName,
            urdfUrl: result.payload.urdfUrl,
            fps: result.payload.fps,
            numFrames: result.payload.numFrames,
            numJoints: result.payload.numJoints,
            durationSec: result.payload.durationSec,
            qaStatus: 'pending',
            jointNames: result.payload.jointNames,
            anomalies: result.payload.anomalies,
            precheckSummary: result.payload.precheckSummary,
            videoUrls: localVideoUrls,
            sourceMode: 'offline_mock',
          },
          auditLogs: [],
          bufferVersion: s.bufferVersion + 1,
        }));

        set({
          localMeshUrls: nextMeshes,
          decodedPointCloud: result.pointCloud ?? null,
          ...(result.pointCloud ? { showPointCloud: true, pointCloudColorMode: 'rgb' } : {}),
          openingLocal: false,
          showOpenSourceModal: false,
        });
        get().syncFromActiveBuffer(
          'local_mcap',
          `本地 MCAP (CDR) · ${mcapFile.name}`,
          result.topics,
          result.diagnostics,
        );
        return;
      }

      if (parquetFile) {
        const ab = await parquetFile.arrayBuffer();
        const payload = await worker.parseLocalParquetBuffer(
          parquetFile.name,
          Comlink.transfer(ab, [ab]),
        );
        if (localUrdfUrl) payload.urdfUrl = localUrdfUrl;
        const buffer = new TimelineBuffer(payload);
        masterClock.loadBuffer(buffer, 0);

        useEpisodeStore.setState((s) => ({
          activeEpisodeId: payload.episodeId,
          activeMeta: {
            episodeId: payload.episodeId,
            episodeCode: payload.episodeCode,
            datasetName: payload.datasetName,
            robotType: payload.robotType,
            taskName: payload.taskName,
            urdfUrl: payload.urdfUrl,
            fps: payload.fps,
            numFrames: payload.numFrames,
            numJoints: payload.numJoints,
            durationSec: payload.durationSec,
            qaStatus: 'pending',
            jointNames: payload.jointNames,
            anomalies: payload.anomalies,
            precheckSummary: payload.precheckSummary,
            videoUrls: localVideoUrls,
            sourceMode: 'offline_mock',
          },
          auditLogs: [],
          bufferVersion: s.bufferVersion + 1,
        }));

        set({ localMeshUrls: nextMeshes, openingLocal: false, showOpenSourceModal: false });
        get().syncFromActiveBuffer('local_parquet', `本地 Parquet · ${parquetFile.name}`);
        return;
      }

      // If user dropped only URDF/STL/MP4, hot-swap onto the currently active episode
      if (localUrdfUrl || Object.keys(localVideoUrls).length > 0 || stlFiles.length > 0) {
        const buf = masterClock.getBuffer();
        if (buf && localUrdfUrl) {
          buf.payload.urdfUrl = localUrdfUrl;
        }
        useEpisodeStore.setState((s) => ({
          activeMeta: s.activeMeta
            ? {
                ...s.activeMeta,
                urdfUrl: localUrdfUrl ?? s.activeMeta.urdfUrl,
                videoUrls:
                  Object.keys(localVideoUrls).length > 0
                    ? { ...s.activeMeta.videoUrls, ...localVideoUrls }
                    : s.activeMeta.videoUrls,
              }
            : null,
          bufferVersion: s.bufferVersion + 1,
        }));
        set({ localMeshUrls: nextMeshes, openingLocal: false, showOpenSourceModal: false });
        return;
      }

      set({
        openingLocal: false,
        localOpenError: '不支持的文件类型，请拖入 .mcap、.parquet、.urdf、.stl 或 .mp4 文件',
      });
    } catch (err) {
      set({
        openingLocal: false,
        localOpenError: err instanceof Error ? err.message : '本地文件解析失败',
      });
    }
  },

  openSampleMcapRecording: async () => {
    set({ openingLocal: true, localOpenError: null });
    try {
      const mcapBuffer = await buildRealSampleMcapArrayBuffer();
      const file = new File([mcapBuffer], 'franka_teleop_sample.mcap', {
        type: 'application/octet-stream',
      });
      await get().openLocalFiles([file]);
    } catch (err) {
      set({
        openingLocal: false,
        localOpenError: err instanceof Error ? err.message : 'MCAP 示例生成失败',
      });
    }
  },

  connectFoxgloveWs: (url) => {
    masterClock.pause();
    set({ liveUrl: url, showOpenSourceModal: false });
    getOrCreateLiveClient().connect(url);
  },

  startSimulatedLive: () => {
    masterClock.pause();
    set({ showOpenSourceModal: false });
    getOrCreateLiveClient().startSimulatedLive();
  },

  disconnectLive: () => {
    liveClient?.disconnect();
    set({ liveState: 'disconnected', liveInfo: '' });
  },
}));
