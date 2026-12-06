import type { AnomalyCategory, AnomalySeverity } from '@/workers/types';

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '';

export type UserRole = 'admin' | 'reviewer' | 'algorithm';
export type QAStatus = 'pending' | 'in_review' | 'approved' | 'rejected';

export interface ApiUser {
  id: string;
  email: string;
  username: string;
  role: UserRole;
  is_active: boolean;
  created_at: string;
}

export interface ApiLoginResponse {
  access_token: string;
  token_type: string;
  user: ApiUser;
}

export interface ApiEpisode {
  id: string;
  episode_code: string;
  dataset_name: string;
  robot_type: string;
  task_name: string;
  fps: number;
  num_frames: number;
  duration_sec: number;
  parquet_key: string;
  video_keys: Record<string, string>;
  urdf_key: string;
  joint_names: string[];
  qa_status: QAStatus;
  assigned_reviewer_id: string | null;
  drop_frame_count: number;
  velocity_spike_count: number;
  tracking_rmse: number;
  precheck_summary: Record<string, unknown>;
  metadata_json: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface ApiEpisodeListResponse {
  items: ApiEpisode[];
  total: number;
  page: number;
  page_size: number;
}

export interface ApiMediaUrls {
  episode_id: string;
  parquet_url: string;
  parquet_presigned_url: string | null;
  video_urls: Record<string, string>;
  video_presigned_urls: Record<string, string>;
  urdf_url: string;
  storage_backend: string;
}

export interface ApiQAAnnotation {
  id: string;
  episode_id: string;
  author_id: string | null;
  start_time_sec: number;
  end_time_sec: number;
  frame_index: number;
  category: AnomalyCategory;
  severity: AnomalySeverity;
  joint_name: string | null;
  metric_value: number | null;
  comment: string;
  source: 'auto_precheck' | 'human';
  is_resolved: boolean;
  created_at: string;
}

export interface ApiAuditLog {
  id: string;
  episode_id: string;
  actor_id: string;
  actor_role: UserRole;
  actor_username: string | null;
  action: string;
  from_status: QAStatus | null;
  to_status: QAStatus | null;
  reason: string;
  payload_json: Record<string, unknown>;
  created_at: string;
}

export interface EpisodeFilterParams {
  qa_status?: QAStatus | '';
  has_anomalies?: boolean;
  q?: string;
  sort_by?: string;
}

let onApiLatencyCb: ((ms: number) => void) | null = null;
export function setApiLatencyListener(cb: ((ms: number) => void) | null): void {
  onApiLatencyCb = cb;
}

export function resolveApiUrl(path: string): string {
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  if (!API_BASE) return path;
  return `${API_BASE.replace(/\/$/, '')}${path}`;
}

async function requestJson<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null,
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const t0 = performance.now();
  const res = await fetch(resolveApiUrl(path), { ...options, headers });
  const elapsed = Math.round(performance.now() - t0);
  onApiLatencyCb?.(elapsed);

  if (!res.ok) {
    let detail = `请求失败 (${res.status})`;
    try {
      const errBody = (await res.json()) as { detail?: string };
      if (errBody?.detail) detail = errBody.detail;
    } catch {
      // ignore non-JSON body
    }
    throw new Error(detail);
  }
  return (await res.json()) as T;
}

export const apiClient = {
  checkHealth(): Promise<{ status: string }> {
    return requestJson('/api/v1/health');
  },

  login(email: string, password: string): Promise<ApiLoginResponse> {
    return requestJson('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },

  getMe(token: string): Promise<ApiUser> {
    return requestJson('/api/v1/auth/me', {}, token);
  },

  fetchEpisodes(token: string, filter: EpisodeFilterParams = {}): Promise<ApiEpisodeListResponse> {
    const qs = new URLSearchParams();
    if (filter.qa_status) qs.set('qa_status', filter.qa_status);
    if (filter.has_anomalies) qs.set('has_anomalies', 'true');
    if (filter.q?.trim()) qs.set('q', filter.q.trim());
    if (filter.sort_by) qs.set('sort_by', filter.sort_by);
    qs.set('page_size', '50');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson(`/api/v1/episodes${suffix}`, {}, token);
  },

  fetchMediaUrls(token: string, episodeId: string): Promise<ApiMediaUrls> {
    return requestJson(`/api/v1/episodes/${episodeId}/media/urls`, {}, token);
  },

  transitionStatus(
    token: string,
    episodeId: string,
    body: {
      target_status: QAStatus;
      expected_current_status?: QAStatus;
      reason?: string;
      rejection_tags?: string[];
    },
  ): Promise<ApiEpisode> {
    return requestJson(
      `/api/v1/episodes/${episodeId}/status`,
      { method: 'POST', body: JSON.stringify(body) },
      token,
    );
  },

  fetchAnnotations(token: string, episodeId: string): Promise<ApiQAAnnotation[]> {
    return requestJson(`/api/v1/episodes/${episodeId}/annotations`, {}, token);
  },

  createAnnotation(
    token: string,
    episodeId: string,
    body: {
      start_time_sec: number;
      end_time_sec: number;
      frame_index: number;
      category: AnomalyCategory;
      severity: AnomalySeverity;
      joint_name: string | null;
      comment: string;
    },
  ): Promise<ApiQAAnnotation> {
    return requestJson(
      `/api/v1/episodes/${episodeId}/annotations`,
      { method: 'POST', body: JSON.stringify(body) },
      token,
    );
  },

  patchAnnotation(
    token: string,
    annotationId: string,
    body: { is_resolved?: boolean; comment?: string },
  ): Promise<ApiQAAnnotation> {
    return requestJson(
      `/api/v1/annotations/${annotationId}`,
      { method: 'PATCH', body: JSON.stringify(body) },
      token,
    );
  },

  fetchAuditLogs(token: string, episodeId: string): Promise<ApiAuditLog[]> {
    return requestJson(`/api/v1/episodes/${episodeId}/audit-logs`, {}, token);
  },

  exportManifest(token: string, qaStatus: QAStatus = 'approved'): Promise<unknown> {
    return requestJson(`/api/v1/episodes/export/manifest?qa_status=${qaStatus}`, {}, token);
  },
};
