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

export interface ApiAgentTrace {
  id: string;
  session_id: string;
  user_id: string;
  episode_id: string | null;
  user_prompt: string;
  assistant_reply: string;
  provider: string;
  model_name: string;
  tool_calls: Array<{
    name: string;
    args: Record<string, unknown>;
    result_summary: string;
    latency_ms: number;
    ok: boolean;
    error?: string | null;
  }>;
  client_actions: Array<{
    action: string;
    payload: Record<string, unknown>;
  }>;
  total_latency_ms: number;
  llm_latency_ms: number;
  tool_latency_ms: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  status: 'success' | 'timeout' | 'fallback' | 'error';
  error_message: string | null;
  feedback_score: number | null;
  feedback_comment: string | null;
  created_at: string;
}

export interface ApiAgentTraceListResponse {
  items: ApiAgentTrace[];
  total: number;
  page: number;
  page_size: number;
}

export interface ApiAgentMetricsSummary {
  total_traces: number;
  success_count: number;
  fallback_count: number;
  timeout_count: number;
  error_count: number;
  p50_latency_ms: number;
  p95_latency_ms: number;
  avg_llm_latency_ms: number;
  avg_tool_latency_ms: number;
  total_prompt_tokens: number;
  total_completion_tokens: number;
  total_tokens: number;
  thumbs_up: number;
  thumbs_down: number;
  satisfaction_rate: number | null;
  tool_distribution: Array<{
    name: string;
    count: number;
    avg_latency_ms: number;
    error_count: number;
  }>;
}

export interface ApiMultipartInitResponse {
  upload_id: string;
  storage_key: string;
  total_parts: number;
  chunk_size: number;
  deduplicated: boolean;
  uploaded_part_numbers: number[];
}

export interface ApiIngestJob {
  id: string;
  upload_session_id: string | null;
  episode_id: string | null;
  episode_code: string;
  status: 'queued' | 'parsing' | 'transcoding' | 'prechecking' | 'ready' | 'failed';
  progress_pct: number;
  stage_message: string;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiTimelineEvent {
  id: string;
  episode_id: string;
  author_id: string | null;
  label: string;
  start_time_sec: number;
  end_time_sec: number;
  color: string;
  note: string;
  metadata_json: Record<string, unknown>;
  created_at: string;
}

export interface ApiDatasetVersion {
  id: string;
  name: string;
  version_tag: string;
  description: string;
  created_by: string;
  is_frozen: boolean;
  manifest_sha256: string;
  episode_count: number;
  total_frames: number;
  total_duration_sec: number;
  filter_snapshot: Record<string, unknown>;
  created_at: string;
}

export interface ApiDatasetVersionDetail extends ApiDatasetVersion {
  items: Array<{
    id: string;
    episode_id: string;
    episode_code: string;
    parquet_key: string;
    video_keys: Record<string, string>;
    num_frames: number;
    duration_sec: number;
    tracking_rmse: number;
  }>;
}

export interface ApiDatasetVersionDiff {
  base_version: ApiDatasetVersion;
  target_version: ApiDatasetVersion;
  added_episodes: string[];
  removed_episodes: string[];
  unchanged_count: number;
  frame_delta: number;
  duration_delta_sec: number;
}

export type PlanTier = 'free' | 'pro' | 'team' | 'enterprise';
export type DeviceStatus = 'online' | 'idle' | 'offline';

export interface ApiOrganization {
  id: string;
  name: string;
  slug: string;
  plan_tier: PlanTier;
  seat_limit: number;
  storage_gb_limit: number;
  ai_quota_monthly: number;
  has_license: boolean;
  created_at: string;
}

export interface ApiProject {
  id: string;
  org_id: string;
  name: string;
  slug: string;
  description: string;
  default_robot_type: string;
  created_at: string;
}

export interface ApiDevice {
  id: string;
  org_id: string;
  project_id: string | null;
  serial_number: string;
  name: string;
  robot_model: string;
  firmware_version: string;
  status: DeviceStatus;
  last_seen_at: string | null;
  created_at: string;
}

export interface ApiKeyRecord {
  id: string;
  org_id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface ApiPlanSpec {
  tier: PlanTier;
  display_name: string;
  price_cny_monthly: number;
  price_label: string;
  seat_limit: number;
  storage_gb_limit: number;
  ai_quota_monthly: number;
  features: string[];
}

export interface ApiUsageQuotaSummary {
  billing_period: string;
  seats_used: number;
  seat_limit: number;
  storage_gb_used: number;
  storage_gb_limit: number;
  ai_calls_used: number;
  ai_quota_monthly: number;
  devices_count: number;
  episodes_count: number;
  estimated_monthly_cny: number;
}

export interface ApiBillingSummary {
  organization: ApiOrganization;
  usage: ApiUsageQuotaSummary;
  plans: ApiPlanSpec[];
  license_info: Record<string, unknown> | null;
}

export interface ApiInvoice {
  id: string;
  invoice_no: string;
  billing_period: string;
  plan_tier: PlanTier;
  payment_channel: 'alipay' | 'wechat_pay' | 'stripe' | 'bank_wire' | string;
  seats: number;
  amount_cny: number;
  status: string;
  created_at: string;
}

export interface ApiVlmDetectedIssue {
  timestamp_sec: number;
  frame_index: number;
  issue_type: string;
  severity: string;
  confidence: number;
  joint_name: string | null;
  description: string;
}

export interface ApiVlmQaJob {
  id: string;
  episode_id: string;
  triggered_by: string | null;
  status: 'queued' | 'running' | 'completed' | 'failed';
  provider: string;
  model_name: string;
  keyframes_sampled: number;
  task_success_pred: boolean;
  confidence_score: number;
  estimated_cost_cny: number;
  summary: string;
  detected_issues: ApiVlmDetectedIssue[];
  created_at: string;
  completed_at: string | null;
}

export interface ApiFrameSearchHit {
  embedding_id: string;
  episode_id: string;
  episode_code: string;
  task_name: string;
  timestamp_sec: number;
  frame_index: number;
  camera_name: string;
  similarity_score: number;
  caption: string;
  semantic_tags: string[];
}

export interface ApiFrameSearchResponse {
  query: string;
  total_indexed_frames: number;
  latency_ms: number;
  hits: ApiFrameSearchHit[];
}

export type ByocProvider = 'aws_s3' | 'aliyun_oss' | 'minio' | 'gcs';

export interface ApiByocBucket {
  id: string;
  org_id: string;
  name: string;
  provider: ByocProvider;
  bucket_name: string;
  region: string;
  endpoint_url: string;
  path_prefix: string;
  access_key_masked: string;
  is_active: boolean;
  last_tested_at: string | null;
  last_test_status: string;
  last_test_message: string;
  created_at: string;
}

export interface ApiByocTestResponse {
  bucket: ApiByocBucket;
  ok: boolean;
  latency_ms: number;
  capabilities: string[];
  message: string;
}

export interface ApiOrgMember {
  id: string;
  user_id: string;
  email: string;
  username: string;
  role: UserRole;
  org_role: string;
  created_at: string;
}

export interface ApiOrgInvite {
  id: string;
  org_id: string;
  email: string;
  invite_role: string;
  token: string;
  expires_at: string;
  accepted_at: string | null;
  created_at: string;
}

export interface ApiSsoConfig {
  enabled: boolean;
  provider: 'feishu' | 'dingtalk' | 'okta' | 'github' | 'custom_oidc' | string;
  issuer_url: string;
  client_id: string;
  has_client_secret: boolean;
  redirect_uri: string;
  allowed_domains: string[];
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

  register(body: {
    email: string;
    password: string;
    username: string;
    org_name: string;
    plan_tier?: PlanTier;
  }): Promise<ApiLoginResponse> {
    return requestJson('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(body),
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

  fetchAgentTraces(
    token: string,
    params: { status?: string; page?: number; page_size?: number } = {},
  ): Promise<ApiAgentTraceListResponse> {
    const qs = new URLSearchParams();
    if (params.status) qs.set('status', params.status);
    qs.set('page', String(params.page ?? 1));
    qs.set('page_size', String(params.page_size ?? 30));
    return requestJson(`/api/v1/agent/traces?${qs.toString()}`, {}, token);
  },

  fetchAgentMetrics(token: string): Promise<ApiAgentMetricsSummary> {
    return requestJson('/api/v1/agent/metrics/summary', {}, token);
  },

  submitTraceFeedback(
    token: string,
    traceId: string,
    feedbackScore: 1 | -1,
    feedbackComment?: string,
  ): Promise<ApiAgentTrace> {
    return requestJson(
      `/api/v1/agent/traces/${traceId}/feedback`,
      {
        method: 'POST',
        body: JSON.stringify({
          feedback_score: feedbackScore,
          feedback_comment: feedbackComment,
        }),
      },
      token,
    );
  },

  // --- M2: Multipart Upload & Async Ingest Pipeline ---
  initMultipartUpload(
    token: string,
    body: {
      filename: string;
      content_type?: string;
      total_size: number;
      chunk_size: number;
      sha256?: string;
      episode_code?: string;
      dataset_name?: string;
      robot_type?: string;
      task_name?: string;
      fps?: number;
      attach_to_episode_id?: string;
      camera_name?: string;
    },
  ): Promise<ApiMultipartInitResponse> {
    return requestJson(
      '/api/v1/uploads/multipart/init',
      { method: 'POST', body: JSON.stringify(body) },
      token,
    );
  },

  async putUploadPart(
    token: string,
    uploadId: string,
    partNumber: number,
    chunk: Blob,
  ): Promise<{ etag: string; uploaded_count: number; total_parts: number }> {
    const res = await fetch(
      resolveApiUrl(`/api/v1/uploads/multipart/${uploadId}/parts/${partNumber}`),
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/octet-stream',
        },
        body: chunk,
      },
    );
    if (!res.ok) {
      throw new Error(`分片 #${partNumber} 上传失败 (${res.status})`);
    }
    return (await res.json()) as { etag: string; uploaded_count: number; total_parts: number };
  },

  completeMultipartUpload(
    token: string,
    uploadId: string,
  ): Promise<{ upload_id: string; storage_key: string; job: ApiIngestJob }> {
    return requestJson(`/api/v1/uploads/multipart/${uploadId}/complete`, { method: 'POST' }, token);
  },

  fetchIngestJobs(token: string): Promise<ApiIngestJob[]> {
    return requestJson('/api/v1/ingest-jobs', {}, token);
  },

  fetchIngestJob(token: string, jobId: string): Promise<ApiIngestJob> {
    return requestJson(`/api/v1/ingest-jobs/${jobId}`, {}, token);
  },

  // --- M2: Timeline Events ---
  fetchTimelineEvents(token: string, episodeId: string): Promise<ApiTimelineEvent[]> {
    return requestJson(`/api/v1/episodes/${episodeId}/events`, {}, token);
  },

  createTimelineEvent(
    token: string,
    episodeId: string,
    body: {
      label: string;
      start_time_sec: number;
      end_time_sec: number;
      color?: string;
      note?: string;
    },
  ): Promise<ApiTimelineEvent> {
    return requestJson(
      `/api/v1/episodes/${episodeId}/events`,
      { method: 'POST', body: JSON.stringify(body) },
      token,
    );
  },

  async deleteTimelineEvent(token: string, eventId: string): Promise<void> {
    const res = await fetch(resolveApiUrl(`/api/v1/events/${eventId}`), {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`删除事件失败 (${res.status})`);
  },

  // --- M2: Immutable Dataset Versions & Diff ---
  fetchDatasetVersions(token: string): Promise<ApiDatasetVersion[]> {
    return requestJson('/api/v1/datasets/versions', {}, token);
  },

  createDatasetVersion(
    token: string,
    body: {
      name: string;
      version_tag: string;
      description?: string;
      qa_status?: QAStatus | null;
      robot_type?: string | null;
    },
  ): Promise<ApiDatasetVersionDetail> {
    return requestJson(
      '/api/v1/datasets/versions',
      { method: 'POST', body: JSON.stringify(body) },
      token,
    );
  },

  fetchDatasetVersionDetail(token: string, versionId: string): Promise<ApiDatasetVersionDetail> {
    return requestJson(`/api/v1/datasets/versions/${versionId}`, {}, token);
  },

  diffDatasetVersions(
    token: string,
    baseId: string,
    targetId: string,
  ): Promise<ApiDatasetVersionDiff> {
    return requestJson(
      `/api/v1/datasets/versions/diff?base_id=${encodeURIComponent(baseId)}&target_id=${encodeURIComponent(targetId)}`,
      {},
      token,
    );
  },

  // --- M3: Enterprise SaaS, Fleet, Scoped API Keys, Billing & Offline License ---
  fetchEnterpriseBilling(token: string): Promise<ApiBillingSummary> {
    return requestJson('/api/v1/enterprise/billing/summary', {}, token);
  },

  changeEnterprisePlan(token: string, planTier: PlanTier): Promise<ApiBillingSummary> {
    return requestJson(
      '/api/v1/enterprise/billing/plan',
      { method: 'POST', body: JSON.stringify({ plan_tier: planTier }) },
      token,
    );
  },

  fetchEnterpriseProjects(token: string): Promise<ApiProject[]> {
    return requestJson('/api/v1/enterprise/projects', {}, token);
  },

  createEnterpriseProject(
    token: string,
    body: {
      name: string;
      slug: string;
      description?: string;
      default_robot_type?: string;
    },
  ): Promise<ApiProject> {
    return requestJson(
      '/api/v1/enterprise/projects',
      { method: 'POST', body: JSON.stringify(body) },
      token,
    );
  },

  fetchEnterpriseDevices(token: string): Promise<ApiDevice[]> {
    return requestJson('/api/v1/enterprise/devices', {}, token);
  },

  registerEnterpriseDevice(
    token: string,
    body: {
      serial_number: string;
      name: string;
      robot_model?: string;
      firmware_version?: string;
      project_id?: string | null;
    },
  ): Promise<ApiDevice> {
    return requestJson(
      '/api/v1/enterprise/devices',
      { method: 'POST', body: JSON.stringify(body) },
      token,
    );
  },

  sendDeviceHeartbeat(token: string, deviceId: string): Promise<ApiDevice> {
    return requestJson(`/api/v1/enterprise/devices/${deviceId}/heartbeat`, { method: 'POST' }, token);
  },

  fetchApiKeys(token: string): Promise<ApiKeyRecord[]> {
    return requestJson('/api/v1/enterprise/api-keys', {}, token);
  },

  createApiKey(
    token: string,
    body: { name: string; scopes: string[]; expires_in_days?: number | null },
  ): Promise<{ api_key: ApiKeyRecord; plaintext_key: string }> {
    return requestJson(
      '/api/v1/enterprise/api-keys',
      { method: 'POST', body: JSON.stringify(body) },
      token,
    );
  },

  revokeApiKey(token: string, keyId: string): Promise<ApiKeyRecord> {
    return requestJson(`/api/v1/enterprise/api-keys/${keyId}/revoke`, { method: 'POST' }, token);
  },

  issueDemoLicense(
    token: string,
    body: { org_name: string; max_seats: number; storage_gb: number; valid_days: number },
  ): Promise<{ license_key: string; payload: Record<string, unknown> }> {
    return requestJson(
      '/api/v1/enterprise/license/issue-demo',
      { method: 'POST', body: JSON.stringify(body) },
      token,
    );
  },

  activateLicense(
    token: string,
    licenseKey: string,
  ): Promise<{ payload: Record<string, unknown>; billing: ApiBillingSummary }> {
    return requestJson(
      '/api/v1/enterprise/license/activate',
      { method: 'POST', body: JSON.stringify({ license_key: licenseKey }) },
      token,
    );
  },

  fetchInvoices(token: string): Promise<ApiInvoice[]> {
    return requestJson('/api/v1/enterprise/billing/invoices', {}, token);
  },

  billingCheckout(
    token: string,
    body: {
      plan_tier: PlanTier;
      payment_channel: 'alipay' | 'wechat_pay' | 'stripe' | 'bank_wire';
      seats: number;
    },
  ): Promise<{ invoice: ApiInvoice; billing: ApiBillingSummary }> {
    return requestJson(
      '/api/v1/enterprise/billing/checkout',
      { method: 'POST', body: JSON.stringify(body) },
      token,
    );
  },

  async exportAuditLogsCsv(token: string): Promise<string> {
    const res = await fetch(resolveApiUrl('/api/v1/enterprise/audit-logs/export?fmt=csv'), {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`导出审计日志失败 (${res.status})`);
    return res.text();
  },

  // --- M4: VLM Visual Semantic QA & Natural Language Frame Search ---
  runVlmQa(
    token: string,
    episodeId: string,
    body: { sample_fps?: number; auto_create_annotations?: boolean } = {},
  ): Promise<ApiVlmQaJob> {
    return requestJson(
      `/api/v1/vision/episodes/${episodeId}/vlm-qa`,
      { method: 'POST', body: JSON.stringify(body) },
      token,
    );
  },

  fetchVlmJobs(token: string, episodeId: string): Promise<ApiVlmQaJob[]> {
    return requestJson(`/api/v1/vision/episodes/${episodeId}/vlm-qa`, {}, token);
  },

  reindexEpisodeFrames(
    token: string,
    episodeId: string,
  ): Promise<{ episode_id: string; indexed_count: number }> {
    return requestJson(`/api/v1/vision/episodes/${episodeId}/index`, { method: 'POST' }, token);
  },

  searchVisualFrames(
    token: string,
    body: { query: string; top_k?: number; episode_id?: string | null },
  ): Promise<ApiFrameSearchResponse> {
    return requestJson('/api/v1/vision/search', { method: 'POST', body: JSON.stringify(body) }, token);
  },

  // --- M4: BYOC Customer Cloud Storage ---
  fetchByocBuckets(token: string): Promise<ApiByocBucket[]> {
    return requestJson('/api/v1/byoc/buckets', {}, token);
  },

  createByocBucket(
    token: string,
    body: {
      name: string;
      provider: ByocProvider;
      bucket_name: string;
      region: string;
      endpoint_url: string;
      path_prefix?: string;
      access_key: string;
      secret_key: string;
    },
  ): Promise<ApiByocBucket> {
    return requestJson('/api/v1/byoc/buckets', { method: 'POST', body: JSON.stringify(body) }, token);
  },

  testByocBucket(token: string, bucketId: string): Promise<ApiByocTestResponse> {
    return requestJson(`/api/v1/byoc/buckets/${bucketId}/test`, { method: 'POST' }, token);
  },

  activateByocBucket(token: string, bucketId: string): Promise<ApiByocBucket> {
    return requestJson(`/api/v1/byoc/buckets/${bucketId}/activate`, { method: 'POST' }, token);
  },

  async deleteByocBucket(token: string, bucketId: string): Promise<void> {
    const res = await fetch(resolveApiUrl(`/api/v1/byoc/buckets/${bucketId}`), {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`删除 BYOC 存储失败 (${res.status})`);
  },

  // --- Track C: Team Members, Invites & Enterprise OIDC SSO ---
  fetchOrgMembers(token: string): Promise<{ members: ApiOrgMember[]; invites: ApiOrgInvite[] }> {
    return requestJson('/api/v1/enterprise/members', {}, token);
  },

  createOrgInvite(
    token: string,
    body: { email: string; role: UserRole },
  ): Promise<ApiOrgInvite> {
    return requestJson(
      '/api/v1/enterprise/invites',
      { method: 'POST', body: JSON.stringify(body) },
      token,
    );
  },

  updateMemberRole(token: string, memberId: string, role: UserRole): Promise<ApiOrgMember> {
    return requestJson(
      `/api/v1/enterprise/members/${memberId}/role`,
      { method: 'PATCH', body: JSON.stringify({ role }) },
      token,
    );
  },

  async removeOrgMember(token: string, memberId: string): Promise<void> {
    const res = await fetch(resolveApiUrl(`/api/v1/enterprise/members/${memberId}`), {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`移出成员失败 (${res.status})`);
  },

  fetchSsoConfig(token: string): Promise<ApiSsoConfig> {
    return requestJson('/api/v1/enterprise/sso', {}, token);
  },

  updateSsoConfig(
    token: string,
    body: {
      enabled: boolean;
      provider: string;
      issuer_url: string;
      client_id: string;
      client_secret?: string;
      redirect_uri?: string;
      allowed_domains?: string[];
    },
  ): Promise<ApiSsoConfig> {
    return requestJson(
      '/api/v1/enterprise/sso',
      { method: 'PUT', body: JSON.stringify(body) },
      token,
    );
  },

  acceptOrgInvite(body: {
    token: string;
    username: string;
    password: string;
  }): Promise<ApiLoginResponse> {
    return requestJson('/api/v1/auth/accept-invite', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  getSsoAuthorizeUrl(orgSlug: string): Promise<{
    provider: string;
    state: string;
    authorize_url: string;
  }> {
    return requestJson(`/api/v1/auth/sso/authorize?org_slug=${encodeURIComponent(orgSlug)}`);
  },

  completeSsoCallback(body: {
    state: string;
    code?: string;
    demo_email?: string;
    demo_username?: string;
  }): Promise<ApiLoginResponse> {
    return requestJson('/api/v1/auth/sso/callback', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  // --- Auth & Live Session Quota ---
  getMyQuota(token: string): Promise<ApiAuthQuota> {
    return requestJson('/api/v1/auth/quota', {}, token);
  },

  // --- v2.1: QA Operational Analytics & Batch Status Transitions ---
  fetchQaAnalytics(token: string): Promise<ApiQAAnalytics> {
    return requestJson('/api/v1/qa/analytics', {}, token);
  },

  batchTransitionQa(
    token: string,
    body: {
      episode_ids: string[];
      target_status: QAStatus;
      reason?: string;
      rejection_tags?: string[];
      auto_claim_pending?: boolean;
    },
  ): Promise<ApiBatchTransitionResponse> {
    return requestJson(
      '/api/v1/qa/batch-transition',
      { method: 'POST', body: JSON.stringify(body) },
      token,
    );
  },

  fetchHfPresets(token: string): Promise<ApiHfDatasetPreset[]> {
    return requestJson('/api/v1/uploads/hf-presets', {}, token);
  },

  importHfDataset(
    token: string,
    body: { repo: string; count?: number; robot_type?: string; fps?: number },
  ): Promise<ApiHfImportResponse> {
    return requestJson(
      '/api/v1/uploads/import-huggingface',
      { method: 'POST', body: JSON.stringify(body) },
      token,
    );
  },
};

export interface ApiAuthQuota {
  org_id: string;
  org_name: string;
  org_slug: string;
  plan_tier: PlanTier;
  billing_period: string;
  seats_used: number;
  seat_limit: number;
  storage_gb_used: number;
  storage_gb_limit: number;
  ai_calls_used: number;
  ai_quota_monthly: number;
  ai_calls_remaining: number;
  devices_count: number;
  episodes_count: number;
}

export interface ApiQAAnalytics {
  total_episodes: number;
  total_frames: number;
  total_duration_sec: number;
  status_counts: Record<string, number>;
  approval_rate_pct: number;
  avg_tracking_rmse: number;
  total_drop_frames: number;
  total_velocity_spikes: number;
  anomaly_by_category: Array<{
    category: string;
    count: number;
    error_count: number;
    warning_count: number;
  }>;
  by_robot_type: Array<{
    key: string;
    total: number;
    approved: number;
    rejected: number;
    pending: number;
    in_review: number;
    approval_rate_pct: number;
    avg_rmse: number;
  }>;
  by_dataset: Array<{
    key: string;
    total: number;
    approved: number;
    rejected: number;
    pending: number;
    in_review: number;
    approval_rate_pct: number;
    avg_rmse: number;
  }>;
  recent_decisions: Array<{
    id: string;
    episode_id: string;
    episode_code: string;
    actor_username: string;
    from_status: QAStatus | null;
    to_status: QAStatus | null;
    reason: string;
    created_at: string;
  }>;
}

export interface ApiBatchTransitionResponse {
  requested: number;
  succeeded: number;
  failed: number;
  results: Array<{
    episode_id: string;
    episode_code: string | null;
    ok: boolean;
    from_status: QAStatus | null;
    to_status: QAStatus | null;
    error: string | null;
  }>;
}

export interface ApiHfDatasetPreset {
  repo: string;
  title: string;
  description: string;
  robot_type: string;
  dof: number;
  fps: number;
  default_count: number;
  imported_count: number;
}

export interface ApiHfImportResponse {
  repo: string;
  codebase_version: string;
  robot_type: string;
  imported_codes: string[];
  skipped_codes: string[];
  episode_ids: string[];
  primary_episode_id: string | null;
}
