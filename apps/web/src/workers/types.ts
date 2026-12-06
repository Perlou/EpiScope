export type AnomalyCategory =
  | 'frame_drop'
  | 'velocity_spike'
  | 'tracking_error'
  | 'nan_value'
  | 'joint_limit'
  | 'collision'
  | 'grasp_failure'
  | 'sensor_glitch'
  | 'other';

export type AnomalySeverity = 'info' | 'warning' | 'critical';

export interface PrecheckAnomaly {
  id: string;
  startTimeSec: number;
  endTimeSec: number;
  frameIndex: number;
  category: AnomalyCategory;
  severity: AnomalySeverity;
  jointName: string | null;
  metricValue: number;
  comment: string;
  source: 'auto_precheck' | 'human';
  isResolved?: boolean;
}

export interface PrecheckConfig {
  /** Use max(dropFactor / fps, fixedDropThresholdSec) when true */
  adaptiveDropThreshold: boolean;
  /** Baseline frame-drop threshold in seconds (default 0.040s = 40ms) */
  fixedDropThresholdSec: number;
  /** Multiplier of expected frame interval (default 1.5x) */
  dropFactor: number;
  /** Joint angular velocity threshold in rad/s (default 4.5) */
  velocityThresholdRadPerSec: number;
  /** Action vs state tracking error threshold in rad (default 0.25) */
  trackingErrorThresholdRad: number;
  /** Minimum sustained duration in seconds for tracking error (default 0.20s) */
  trackingErrorMinDurationSec: number;
  /** Merge adjacent anomalies of same joint+category within window (default 0.30s) */
  mergeWindowSec: number;
  /** Max joint speed below which a frame is considered idle (default 0.02 rad/s) */
  idleVelocityThreshold: number;
}

export const DEFAULT_PRECHECK_CONFIG: PrecheckConfig = {
  adaptiveDropThreshold: true,
  fixedDropThresholdSec: 0.04,
  dropFactor: 1.5,
  velocityThresholdRadPerSec: 4.5,
  trackingErrorThresholdRad: 0.25,
  trackingErrorMinDurationSec: 0.2,
  mergeWindowSec: 0.3,
  idleVelocityThreshold: 0.02,
};

export interface PrecheckSummary {
  dropFrameCount: number;
  velocitySpikeCount: number;
  trackingErrorCount: number;
  nanCount: number;
  idleFrameRatio: number;
  trackingRmse: number;
  maxVelocitySpike: number;
  effectiveDropThresholdMs: number;
  perJointRmse: Record<string, number>;
}

/**
 * Structure-of-Arrays (SoA) binary episode buffer transferred zero-copy
 * from Web Worker to Main Thread via Transferable Objects.
 */
export interface SoAEpisodePayload {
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
  jointNames: string[];
  /** Length = numFrames, monotonic relative seconds (Float64 for sub-ms precision) */
  timestamps: Float64Array;
  /** Length = numFrames */
  frameIndices: Int32Array;
  /** Channel-major Float32Array: obsState[jointIdx * numFrames + frameIdx] */
  obsState: Float32Array;
  /** Channel-major Float32Array: action[jointIdx * numFrames + frameIdx] */
  action: Float32Array;
  anomalies: PrecheckAnomaly[];
  precheckSummary: PrecheckSummary;
}

export interface ParquetLoadRequest {
  episodeId: string;
  episodeCode: string;
  datasetName: string;
  robotType: string;
  taskName: string;
  urdfUrl: string;
  parquetUrl: string;
  fps: number;
  jointNames: string[];
  authToken?: string;
  precheckConfig?: Partial<PrecheckConfig>;
}

export interface MockEpisodePreset {
  episodeId: string;
  episodeCode: string;
  taskName: string;
  durationSec: number;
  fps: number;
  seed: number;
  injectAnomalies: boolean;
}

import type { DiagnosticLogEntry, TopicChannelInfo } from '@/core/DataSourceTypes';

export interface DecodedPointCloudPayload {
  topic: string;
  pointCount: number;
  xyz: Float32Array;
  rgb: Uint8Array | null;
}

export interface LocalMcapWorkerResult {
  payload: SoAEpisodePayload;
  topics: TopicChannelInfo[];
  diagnostics: DiagnosticLogEntry[];
  pointCloud?: DecodedPointCloudPayload | null;
  compressedImageCount?: number;
}

export interface EpisodeWorkerApi {
  parseParquetFromUrl(req: ParquetLoadRequest): Promise<SoAEpisodePayload>;
  parseLocalParquetBuffer(fileName: string, buffer: ArrayBuffer): Promise<SoAEpisodePayload>;
  parseLocalMcapBuffer(fileName: string, buffer: ArrayBuffer): Promise<LocalMcapWorkerResult>;
  generateMockEpisode(preset: MockEpisodePreset): Promise<SoAEpisodePayload>;
}
