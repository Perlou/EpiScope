import { create } from 'zustand';
import { masterClock } from '@/core/MasterClock';
import { EpisodeBufferLRU, TimelineBuffer } from '@/core/TimelineBuffer';
import {
  apiClient,
  resolveApiUrl,
  type ApiAuditLog,
  type ApiEpisode,
  type ApiQAAnnotation,
  type ApiTimelineEvent,
  type EpisodeFilterParams,
  type QAStatus,
} from '@/services/apiClient';
import { useAuthStore } from '@/store/useAuthStore';
import { getEpisodeWorker } from '@/workers/workerClient';
import type {
  AnomalyCategory,
  AnomalySeverity,
  MockEpisodePreset,
  PrecheckAnomaly,
  PrecheckSummary,
  SoAEpisodePayload,
} from '@/workers/types';

export interface EpisodeCatalogItem {
  id: string;
  episodeCode: string;
  datasetName: string;
  robotType: string;
  taskName: string;
  durationSec: number;
  fps: number;
  qaStatus: QAStatus;
  dropFrameCount?: number;
  velocitySpikeCount?: number;
  trackingRmse?: number;
  urdfKey?: string;
  jointNames?: string[];
  preset?: MockEpisodePreset;
  videoUrls?: Record<string, string>;
}

export interface ActiveEpisodeMeta {
  episodeId: string;
  episodeCode: string;
  datasetName: string;
  robotType: string;
  taskName: string;
  urdfUrl: string;
  fps: number;
  numFrames: number;
  numJoints: number;
  durationSec: number;
  qaStatus: QAStatus;
  jointNames: string[];
  anomalies: PrecheckAnomaly[];
  precheckSummary: PrecheckSummary;
  videoUrls: Record<string, string>;
  sourceMode: 'api' | 'offline_mock';
}

const DEFAULT_MOCK_CATALOG: EpisodeCatalogItem[] = [
  {
    id: 'mock-ep-001',
    episodeCode: 'EP-MOCK-001',
    datasetName: 'episcope/mock_franka_pick_place',
    robotType: 'franka_panda',
    taskName: '方块抓取放置（含 3 类注入异常）',
    durationSec: 20,
    fps: 30,
    qaStatus: 'pending',
    dropFrameCount: 1,
    velocitySpikeCount: 3,
    preset: {
      episodeId: 'mock-ep-001',
      episodeCode: 'EP-MOCK-001',
      taskName: '方块抓取放置（含 3 类注入异常）',
      durationSec: 20,
      fps: 30,
      seed: 42,
      injectAnomalies: true,
    },
  },
  {
    id: 'mock-ep-002',
    episodeCode: 'EP-MOCK-002',
    datasetName: 'episcope/mock_franka_pick_place',
    robotType: 'franka_panda',
    taskName: '积木堆叠基准（无异常正常样本）',
    durationSec: 18,
    fps: 30,
    qaStatus: 'approved',
    dropFrameCount: 0,
    velocitySpikeCount: 0,
    preset: {
      episodeId: 'mock-ep-002',
      episodeCode: 'EP-MOCK-002',
      taskName: '积木堆叠基准（无异常正常样本）',
      durationSec: 18,
      fps: 30,
      seed: 108,
      injectAnomalies: false,
    },
  },
  {
    id: 'mock-ep-003',
    episodeCode: 'EP-MOCK-003',
    datasetName: 'episcope/mock_franka_pick_place',
    robotType: 'franka_panda',
    taskName: '高频轴孔装配（50Hz 自适应检测）',
    durationSec: 16,
    fps: 50,
    qaStatus: 'in_review',
    dropFrameCount: 1,
    velocitySpikeCount: 2,
    preset: {
      episodeId: 'mock-ep-003',
      episodeCode: 'EP-MOCK-003',
      taskName: '高频轴孔装配（50Hz 自适应检测）',
      durationSec: 16,
      fps: 50,
      seed: 777,
      injectAnomalies: true,
    },
  },
];

const bufferCache = new EpisodeBufferLRU(2);

function mapApiEpisodeToCatalog(ep: ApiEpisode): EpisodeCatalogItem {
  return {
    id: ep.id,
    episodeCode: ep.episode_code,
    datasetName: ep.dataset_name,
    robotType: ep.robot_type,
    taskName: ep.task_name,
    durationSec: ep.duration_sec,
    fps: ep.fps,
    qaStatus: ep.qa_status,
    dropFrameCount: ep.drop_frame_count,
    velocitySpikeCount: ep.velocity_spike_count,
    trackingRmse: ep.tracking_rmse,
    urdfKey: ep.urdf_key,
    jointNames: ep.joint_names,
  };
}

function mapApiAnnotationToAnomaly(a: ApiQAAnnotation): PrecheckAnomaly {
  return {
    id: a.id,
    startTimeSec: a.start_time_sec,
    endTimeSec: a.end_time_sec,
    frameIndex: a.frame_index,
    category: a.category,
    severity: a.severity,
    jointName: a.joint_name,
    metricValue: a.metric_value ?? 0,
    comment: a.comment,
    source: a.source,
    isResolved: a.is_resolved,
  };
}

function extractMeta(
  payload: SoAEpisodePayload,
  videoUrls: Record<string, string>,
  qaStatus: QAStatus,
  sourceMode: 'api' | 'offline_mock',
  anomaliesOverride?: PrecheckAnomaly[],
): ActiveEpisodeMeta {
  return {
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
    qaStatus,
    jointNames: payload.jointNames,
    anomalies: anomaliesOverride ?? payload.anomalies,
    precheckSummary: payload.precheckSummary,
    videoUrls,
    sourceMode,
  };
}

/**
 * Low-frequency UI store ONLY.
 * ARCHITECTURAL RED LINE: currentTime, frameIndex, and jointStates are NEVER stored here.
 */
interface EpisodeStoreState {
  catalog: EpisodeCatalogItem[];
  filters: EpisodeFilterParams;
  activeEpisodeId: string | null;
  activeMeta: ActiveEpisodeMeta | null;
  timelineEvents: ApiTimelineEvent[];
  auditLogs: ApiAuditLog[];
  bufferVersion: number;
  loading: boolean;
  qaActionLoading: boolean;
  error: string | null;

  // Plot & 3D view preferences
  selectedJointIndices: number[];
  showAction: boolean;
  showErrorMode: boolean;
  showEefTrail: boolean;

  setFilters: (patch: Partial<EpisodeFilterParams>) => Promise<void>;
  refreshCatalog: () => Promise<void>;
  loadEpisodeById: (episodeId: string) => Promise<void>;
  transitionActiveStatus: (
    targetStatus: QAStatus,
    reason?: string,
    rejectionTags?: string[],
  ) => Promise<void>;
  createHumanAnnotation: (input: {
    startTimeSec: number;
    endTimeSec: number;
    frameIndex: number;
    category: AnomalyCategory;
    severity: AnomalySeverity;
    jointName: string | null;
    comment: string;
  }) => Promise<void>;
  toggleAnnotationResolved: (annotationId: string, resolved: boolean) => Promise<void>;
  createTimelineEvent: (input: {
    label: string;
    startTimeSec: number;
    endTimeSec: number;
    color: string;
    note?: string;
  }) => Promise<void>;
  deleteTimelineEvent: (eventId: string) => Promise<void>;

  toggleJointSelection: (jointIndex: number) => void;
  setSelectedJointIndices: (indices: number[]) => void;
  setShowAction: (show: boolean) => void;
  setShowErrorMode: (show: boolean) => void;
  setShowEefTrail: (show: boolean) => void;
}

export const useEpisodeStore = create<EpisodeStoreState>((set, get) => ({
  catalog: DEFAULT_MOCK_CATALOG,
  filters: { qa_status: '', has_anomalies: false, q: '', sort_by: 'code_asc' },
  activeEpisodeId: null,
  activeMeta: null,
  timelineEvents: [],
  auditLogs: [],
  bufferVersion: 0,
  loading: false,
  qaActionLoading: false,
  error: null,

  selectedJointIndices: [0, 2, 4],
  showAction: true,
  showErrorMode: false,
  showEefTrail: true,

  setFilters: async (patch) => {
    set((s) => ({ filters: { ...s.filters, ...patch } }));
    await get().refreshCatalog();
  },

  refreshCatalog: async () => {
    const { mode, token } = useAuthStore.getState();
    const filters = get().filters;

    if (mode === 'api' && token) {
      try {
        const res = await apiClient.fetchEpisodes(token, filters);
        const items = res.items.map(mapApiEpisodeToCatalog);
        set({ catalog: items, error: null });
        const curId = get().activeEpisodeId;
        if (items.length > 0 && (!curId || !items.some((i) => i.id === curId))) {
          await get().loadEpisodeById(items[0].id);
        }
        return;
      } catch (err) {
        set({ error: err instanceof Error ? err.message : '加载轨迹列表失败' });
        return;
      }
    }

    // Offline mock filtering
    const filtered = DEFAULT_MOCK_CATALOG.filter((ep) => {
      if (filters.qa_status && ep.qaStatus !== filters.qa_status) return false;
      if (filters.has_anomalies && (ep.dropFrameCount ?? 0) === 0 && (ep.velocitySpikeCount ?? 0) === 0) {
        return false;
      }
      if (filters.q?.trim()) {
        const kw = filters.q.trim().toLowerCase();
        if (
          !ep.episodeCode.toLowerCase().includes(kw) &&
          !ep.taskName.toLowerCase().includes(kw)
        ) {
          return false;
        }
      }
      return true;
    });
    set({ catalog: filtered });
    const curId = get().activeEpisodeId;
    if (filtered.length > 0 && (!curId || !filtered.some((i) => i.id === curId))) {
      await get().loadEpisodeById(filtered[0].id);
    }
  },

  loadEpisodeById: async (episodeId: string) => {
    const item = get().catalog.find((c) => c.id === episodeId);
    if (!item) return;

    const { mode, token } = useAuthStore.getState();
    set({ loading: true, error: null, activeEpisodeId: episodeId });

    try {
      if (mode === 'api' && token && !item.preset) {
        // Real full-stack Range loading via Web Worker + hyparquet
        const [mediaUrls, apiAnns, apiLogs, apiEvents] = await Promise.all([
          apiClient.fetchMediaUrls(token, episodeId),
          apiClient.fetchAnnotations(token, episodeId),
          apiClient.fetchAuditLogs(token, episodeId),
          apiClient.fetchTimelineEvents(token, episodeId),
        ]);

        const parquetUrl =
          mediaUrls.parquet_presigned_url ?? resolveApiUrl(mediaUrls.parquet_url);

        let buffer = bufferCache.get(episodeId);
        if (!buffer) {
          const worker = getEpisodeWorker();
          const payload = await worker.parseParquetFromUrl({
            episodeId: item.id,
            episodeCode: item.episodeCode,
            datasetName: item.datasetName,
            robotType: item.robotType,
            taskName: item.taskName,
            urdfUrl: mediaUrls.urdf_url,
            parquetUrl,
            fps: item.fps,
            jointNames: item.jointNames ?? [],
            authToken: mediaUrls.parquet_presigned_url ? undefined : token,
          });
          buffer = new TimelineBuffer(payload);
          bufferCache.set(episodeId, buffer);
        }

        // Append ?token= to proxy video URLs so HTML5 <video> supports Range auth seamlessly
        const resolvedVideos: Record<string, string> = {};
        for (const [cam, proxyPath] of Object.entries(mediaUrls.video_urls)) {
          const presigned = mediaUrls.video_presigned_urls[cam];
          resolvedVideos[cam] =
            presigned ?? `${resolveApiUrl(proxyPath)}?token=${encodeURIComponent(token)}`;
        }

        const mappedAnns = apiAnns.map(mapApiAnnotationToAnomaly);
        // Keep buffer anomalies synced with DB (auto_precheck + human) for timeline & uPlot
        buffer.payload.anomalies = mappedAnns;

        masterClock.loadBuffer(buffer, 0);

        set((state) => ({
          activeMeta: extractMeta(buffer!.payload, resolvedVideos, item.qaStatus, 'api', mappedAnns),
          timelineEvents: apiEvents,
          auditLogs: apiLogs,
          bufferVersion: state.bufferVersion + 1,
          loading: false,
        }));
        return;
      }

      // Offline Mock Worker path
      let buffer = bufferCache.get(episodeId);
      if (!buffer) {
        const worker = getEpisodeWorker();
        const preset = item.preset ?? DEFAULT_MOCK_CATALOG[0].preset!;
        const payload = await worker.generateMockEpisode(preset);
        buffer = new TimelineBuffer(payload);
        bufferCache.set(episodeId, buffer);
      }

      masterClock.loadBuffer(buffer, 0);
      set((state) => ({
        activeMeta: extractMeta(buffer!.payload, item.videoUrls ?? {}, item.qaStatus, 'offline_mock'),
        timelineEvents: [],
        auditLogs: [],
        bufferVersion: state.bufferVersion + 1,
        loading: false,
      }));
    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : '加载 Episode 失败',
      });
    }
  },

  transitionActiveStatus: async (targetStatus, reason = '', rejectionTags = []) => {
    const meta = get().activeMeta;
    const { mode, token } = useAuthStore.getState();
    if (!meta || mode !== 'api' || !token) return;

    set({ qaActionLoading: true, error: null });
    try {
      const updated = await apiClient.transitionStatus(token, meta.episodeId, {
        target_status: targetStatus,
        expected_current_status: meta.qaStatus,
        reason,
        rejection_tags: rejectionTags,
      });
      const logs = await apiClient.fetchAuditLogs(token, meta.episodeId);
      set((state) => ({
        qaActionLoading: false,
        auditLogs: logs,
        activeMeta: state.activeMeta ? { ...state.activeMeta, qaStatus: updated.qa_status } : null,
        catalog: state.catalog.map((c) =>
          c.id === updated.id ? { ...c, qaStatus: updated.qa_status } : c,
        ),
      }));
    } catch (err) {
      set({
        qaActionLoading: false,
        error: err instanceof Error ? err.message : '状态流转失败',
      });
    }
  },

  createHumanAnnotation: async (input) => {
    const meta = get().activeMeta;
    const { mode, token } = useAuthStore.getState();
    if (!meta || mode !== 'api' || !token) return;

    set({ qaActionLoading: true, error: null });
    try {
      const created = await apiClient.createAnnotation(token, meta.episodeId, {
        start_time_sec: input.startTimeSec,
        end_time_sec: input.endTimeSec,
        frame_index: input.frameIndex,
        category: input.category,
        severity: input.severity,
        joint_name: input.jointName,
        comment: input.comment,
      });
      const mapped = mapApiAnnotationToAnomaly(created);
      const logs = await apiClient.fetchAuditLogs(token, meta.episodeId);

      const buf = masterClock.getBuffer();
      const nextAnns = [...meta.anomalies, mapped].sort((a, b) => a.startTimeSec - b.startTimeSec);
      if (buf) {
        buf.payload.anomalies = nextAnns;
      }

      set((state) => ({
        qaActionLoading: false,
        auditLogs: logs,
        activeMeta: state.activeMeta ? { ...state.activeMeta, anomalies: nextAnns } : null,
      }));
      // Trigger timeline & plot repaint
      masterClock.seek(masterClock.getCurrentTime());
    } catch (err) {
      set({
        qaActionLoading: false,
        error: err instanceof Error ? err.message : '创建人工标注失败',
      });
    }
  },

  toggleAnnotationResolved: async (annotationId, resolved) => {
    const meta = get().activeMeta;
    const { mode, token } = useAuthStore.getState();
    if (!meta || mode !== 'api' || !token) return;

    try {
      await apiClient.patchAnnotation(token, annotationId, { is_resolved: resolved });
      const nextAnns = meta.anomalies.map((a) =>
        a.id === annotationId ? { ...a, isResolved: resolved } : a,
      );
      set((state) => ({
        activeMeta: state.activeMeta ? { ...state.activeMeta, anomalies: nextAnns } : null,
      }));
    } catch (err) {
      set({ error: err instanceof Error ? err.message : '更新标注状态失败' });
    }
  },

  createTimelineEvent: async (input) => {
    const meta = get().activeMeta;
    const { mode, token } = useAuthStore.getState();
    if (!meta || mode !== 'api' || !token) return;
    try {
      const created = await apiClient.createTimelineEvent(token, meta.episodeId, {
        label: input.label,
        start_time_sec: input.startTimeSec,
        end_time_sec: input.endTimeSec,
        color: input.color,
        note: input.note,
      });
      set((s) => ({
        timelineEvents: [...s.timelineEvents, created].sort(
          (a, b) => a.start_time_sec - b.start_time_sec,
        ),
      }));
      masterClock.seek(masterClock.getCurrentTime());
    } catch (err) {
      set({ error: err instanceof Error ? err.message : '创建事件切片失败' });
    }
  },

  deleteTimelineEvent: async (eventId) => {
    const { mode, token } = useAuthStore.getState();
    if (mode !== 'api' || !token) return;
    try {
      await apiClient.deleteTimelineEvent(token, eventId);
      set((s) => ({
        timelineEvents: s.timelineEvents.filter((e) => e.id !== eventId),
      }));
      masterClock.seek(masterClock.getCurrentTime());
    } catch (err) {
      set({ error: err instanceof Error ? err.message : '删除事件切片失败' });
    }
  },

  toggleJointSelection: (jointIndex: number) => {
    const current = get().selectedJointIndices;
    if (current.includes(jointIndex)) {
      if (current.length <= 1) return;
      set({ selectedJointIndices: current.filter((i) => i !== jointIndex) });
    } else {
      set({ selectedJointIndices: [...current, jointIndex].sort((a, b) => a - b) });
    }
  },

  setSelectedJointIndices: (indices: number[]) => {
    set({ selectedJointIndices: indices.length > 0 ? indices : [0] });
  },

  setShowAction: (show: boolean) => set({ showAction: show }),
  setShowErrorMode: (show: boolean) => set({ showErrorMode: show }),
  setShowEefTrail: (show: boolean) => set({ showEefTrail: show }),
}));
