import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  CreditCard,
  Download,
  FolderKanban,
  HardDrive,
  KeyRound,
  Plus,
  Receipt,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  apiClient,
  type ApiBillingSummary,
  type ApiByocBucket,
  type ApiDevice,
  type ApiInvoice,
  type ApiKeyRecord,
  type ApiOrgInvite,
  type ApiOrgMember,
  type ApiProject,
  type ApiSsoConfig,
  type ByocProvider,
  type PlanTier,
  type UserRole,
} from '@/services/apiClient';
import { useAuthStore } from '@/store/useAuthStore';

interface EnterpriseConsoleModalProps {
  open: boolean;
  onClose: () => void;
}

type ConsoleTab = 'org' | 'team' | 'keys' | 'billing' | 'byoc' | 'license';

const PROVIDER_LABELS: Record<ByocProvider, string> = {
  aliyun_oss: '阿里云 OSS',
  aws_s3: 'AWS S3',
  minio: '私有化 MinIO',
  gcs: 'Google Cloud Storage',
};

const ALL_SCOPES: Array<{ id: string; label: string }> = [
  { id: 'episodes:read', label: '读取轨迹 (episodes:read)' },
  { id: 'ingest:write', label: '上传入湖 (ingest:write)' },
  { id: 'datasets:read', label: '拉取数据集 (datasets:read)' },
  { id: 'qa:write', label: '质检标注 (qa:write)' },
  { id: 'agent:invoke', label: '调用 Copilot (agent:invoke)' },
];

const FEATURE_LABELS: Record<string, string> = {
  byoc_storage: 'BYOC 自有云存储',
  oidc_sso: '企业 OIDC / SAML SSO',
  vlm_qa: 'VLM 视觉语义质检集群',
  unlimited_fleets: '无限机器人机队接入',
};

const TIER_BADGE: Record<PlanTier, string> = {
  free: 'bg-zinc-800 text-zinc-300 border-zinc-700',
  pro: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
  team: 'bg-violet-500/15 text-violet-300 border-violet-500/35',
  enterprise: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
};

function formatTime(iso: string | null): string {
  if (!iso) return '从未';
  return new Date(iso).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function EnterpriseConsoleModal({ open, onClose }: EnterpriseConsoleModalProps) {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const mode = useAuthStore((s) => s.mode);

  const [tab, setTab] = useState<ConsoleTab>('org');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [billing, setBilling] = useState<ApiBillingSummary | null>(null);
  const [projects, setProjects] = useState<ApiProject[]>([]);
  const [devices, setDevices] = useState<ApiDevice[]>([]);
  const [apiKeys, setApiKeys] = useState<ApiKeyRecord[]>([]);
  const [byocBuckets, setByocBuckets] = useState<ApiByocBucket[]>([]);
  const [invoices, setInvoices] = useState<ApiInvoice[]>([]);
  const [members, setMembers] = useState<ApiOrgMember[]>([]);
  const [invites, setInvites] = useState<ApiOrgInvite[]>([]);
  const [ssoCfg, setSsoCfg] = useState<ApiSsoConfig | null>(null);
  const [byocCaps, setByocCaps] = useState<Record<string, string[]>>({});

  // Team invite & SSO form
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<UserRole>('reviewer');
  const [ssoProvider, setSsoProvider] = useState('feishu');
  const [ssoIssuer, setSsoIssuer] = useState('https://open.feishu.cn/open-apis/authen/v1');
  const [ssoClientId, setSsoClientId] = useState('');
  const [ssoSecret, setSsoSecret] = useState('');
  const [ssoDomains, setSsoDomains] = useState('');
  const [ssoEnabled, setSsoEnabled] = useState(true);
  const [ssoTestUrl, setSsoTestUrl] = useState<string | null>(null);

  // Checkout form
  const [checkoutTier, setCheckoutTier] = useState<PlanTier>('team');
  const [checkoutChannel, setCheckoutChannel] = useState<
    'alipay' | 'wechat_pay' | 'stripe' | 'bank_wire'
  >('alipay');
  const [checkoutSeats, setCheckoutSeats] = useState(5);

  // Create BYOC bucket form
  const [byocName, setByocName] = useState('');
  const [byocProvider, setByocProvider] = useState<ByocProvider>('aliyun_oss');
  const [byocBucketName, setByocBucketName] = useState('');
  const [byocRegion, setByocRegion] = useState('cn-hangzhou');
  const [byocEndpoint, setByocEndpoint] = useState('https://oss-cn-hangzhou.aliyuncs.com');
  const [byocAk, setByocAk] = useState('');
  const [byocSk, setByocSk] = useState('');

  // Create project form
  const [projName, setProjName] = useState('');
  const [projSlug, setProjSlug] = useState('');
  const [projRobot, setProjRobot] = useState('franka_panda');

  // Register device form
  const [devSn, setDevSn] = useState('');
  const [devName, setDevName] = useState('');
  const [devModel, setDevModel] = useState('franka_panda');
  const [devFw, setDevFw] = useState('v2.5.0');

  // Create API key form
  const [keyName, setKeyName] = useState('');
  const [keyDays, setKeyDays] = useState(90);
  const [selectedScopes, setSelectedScopes] = useState<string[]>([
    'episodes:read',
    'ingest:write',
    'datasets:read',
  ]);
  const [newlyIssuedKey, setNewlyIssuedKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  // License form
  const [licenseInput, setLicenseInput] = useState('');

  const isAdmin = user?.role === 'admin';
  const canManageAssets = user?.role === 'admin' || user?.role === 'algorithm';

  const flashToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg((curr) => (curr === msg ? null : curr)), 3500);
  };

  const refreshAll = useCallback(async () => {
    if (!token || mode !== 'api') return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const [b, p, d, k, byoc, inv, memRes, ssoRes] = await Promise.all([
        apiClient.fetchEnterpriseBilling(token),
        apiClient.fetchEnterpriseProjects(token),
        apiClient.fetchEnterpriseDevices(token),
        apiClient.fetchApiKeys(token),
        apiClient.fetchByocBuckets(token),
        apiClient.fetchInvoices(token),
        apiClient.fetchOrgMembers(token),
        apiClient.fetchSsoConfig(token),
      ]);
      setBilling(b);
      setProjects(p);
      setDevices(d);
      setApiKeys(k);
      setByocBuckets(byoc);
      setInvoices(inv);
      setMembers(memRes.members);
      setInvites(memRes.invites);
      setSsoCfg(ssoRes);
      if (ssoRes.issuer_url) setSsoIssuer(ssoRes.issuer_url);
      if (ssoRes.client_id) setSsoClientId(ssoRes.client_id);
      if (ssoRes.provider) setSsoProvider(ssoRes.provider);
      setSsoEnabled(ssoRes.enabled);
      setSsoDomains(ssoRes.allowed_domains.join(', '));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '加载企业控制台数据失败');
    } finally {
      setLoading(false);
    }
  }, [token, mode]);

  useEffect(() => {
    if (open) {
      void refreshAll();
    }
  }, [open, refreshAll]);

  if (!open) return null;

  const handleCreateProject = async () => {
    if (!token || !projName.trim() || !projSlug.trim()) return;
    setErrorMsg(null);
    try {
      const created = await apiClient.createEnterpriseProject(token, {
        name: projName.trim(),
        slug: projSlug.trim().toLowerCase(),
        default_robot_type: projRobot,
      });
      setProjects((prev) => [created, ...prev]);
      setProjName('');
      setProjSlug('');
      flashToast(`已创建项目「${created.name}」`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '创建项目失败');
    }
  };

  const handleRegisterDevice = async () => {
    if (!token || !devSn.trim() || !devName.trim()) return;
    setErrorMsg(null);
    try {
      const created = await apiClient.registerEnterpriseDevice(token, {
        serial_number: devSn.trim(),
        name: devName.trim(),
        robot_model: devModel,
        firmware_version: devFw,
        project_id: projects[0]?.id ?? null,
      });
      setDevices((prev) => [created, ...prev]);
      setDevSn('');
      setDevName('');
      flashToast(`机台 ${created.serial_number} 已注册上线`);
      void refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '注册机台失败');
    }
  };

  const handleHeartbeat = async (deviceId: string) => {
    if (!token) return;
    try {
      const updated = await apiClient.sendDeviceHeartbeat(token, deviceId);
      setDevices((prev) => prev.map((d) => (d.id === deviceId ? updated : d)));
      flashToast(`已上报机台 ${updated.serial_number} 心跳`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '心跳上报失败');
    }
  };

  const handleCreateApiKey = async () => {
    if (!token || !keyName.trim()) return;
    setErrorMsg(null);
    try {
      const res = await apiClient.createApiKey(token, {
        name: keyName.trim(),
        scopes: selectedScopes.length > 0 ? selectedScopes : ['episodes:read'],
        expires_in_days: keyDays,
      });
      setApiKeys((prev) => [res.api_key, ...prev]);
      setNewlyIssuedKey(res.plaintext_key);
      setCopiedKey(false);
      setKeyName('');
      flashToast('已签发新的 Scoped API Key，请立即保存明文密钥');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '创建 API Key 失败');
    }
  };

  const handleRevokeKey = async (keyId: string) => {
    if (!token) return;
    try {
      const updated = await apiClient.revokeApiKey(token, keyId);
      setApiKeys((prev) => prev.map((k) => (k.id === keyId ? updated : k)));
      flashToast('API Key 已立即吊销失效');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '吊销失败');
    }
  };

  const handleChangePlan = async (tier: PlanTier) => {
    if (!token) return;
    setErrorMsg(null);
    try {
      const updated = await apiClient.changeEnterprisePlan(token, tier);
      setBilling(updated);
      void useAuthStore.getState().refreshQuota();
      flashToast(`租户套餐已切换至 ${tier.toUpperCase()}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '切换套餐失败');
    }
  };

  const handleIssueDemoLicense = async () => {
    if (!token) return;
    setErrorMsg(null);
    try {
      const res = await apiClient.issueDemoLicense(token, {
        org_name: billing?.organization.name ?? 'Acme Robotics Enterprise',
        max_seats: 200,
        storage_gb: 50000,
        valid_days: 365,
      });
      setLicenseInput(res.license_key);
      flashToast('已签发演示离线 License（Ed25519 非对称签名），点击下方按钮激活');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '签发演示 License 失败');
    }
  };

  const handleActivateLicense = async () => {
    if (!token || !licenseInput.trim()) return;
    setErrorMsg(null);
    try {
      const res = await apiClient.activateLicense(token, licenseInput.trim());
      setBilling(res.billing);
      void useAuthStore.getState().refreshQuota();
      setLicenseInput('');
      flashToast('离线私有化 Enterprise License 校验通过并已生效！');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'License 激活失败');
    }
  };

  const handleCreateByoc = async () => {
    if (!token || !byocName.trim() || !byocBucketName.trim() || !byocAk.trim() || !byocSk.trim()) {
      return;
    }
    setErrorMsg(null);
    try {
      const created = await apiClient.createByocBucket(token, {
        name: byocName.trim(),
        provider: byocProvider,
        bucket_name: byocBucketName.trim().toLowerCase(),
        region: byocRegion.trim(),
        endpoint_url: byocEndpoint.trim(),
        access_key: byocAk.trim(),
        secret_key: byocSk.trim(),
      });
      setByocBuckets((prev) => [created, ...prev]);
      setByocName('');
      setByocBucketName('');
      setByocAk('');
      setByocSk('');
      flashToast(`已挂载自有云存储桶 ${created.bucket_name}（密钥已脱敏保存）`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '挂载 BYOC 存储失败');
    }
  };

  const handleTestByoc = async (bucketId: string) => {
    if (!token) return;
    setErrorMsg(null);
    try {
      const res = await apiClient.testByocBucket(token, bucketId);
      setByocBuckets((prev) => prev.map((b) => (b.id === bucketId ? res.bucket : b)));
      setByocCaps((prev) => ({ ...prev, [bucketId]: res.capabilities }));
      flashToast(`${res.message}（延迟 ${res.latency_ms} ms）`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '连通性探测失败');
    }
  };

  const handleActivateByoc = async (bucketId: string) => {
    if (!token) return;
    setErrorMsg(null);
    try {
      const updated = await apiClient.activateByocBucket(token, bucketId);
      setByocBuckets((prev) =>
        prev.map((b) => ({ ...b, is_active: b.id === updated.id })),
      );
      flashToast(`已将 ${updated.bucket_name} 设为当前组织默认 BYOC 主存储`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '切换主存储失败');
    }
  };

  const handleDeleteByoc = async (bucketId: string) => {
    if (!token) return;
    try {
      await apiClient.deleteByocBucket(token, bucketId);
      setByocBuckets((prev) => prev.filter((b) => b.id !== bucketId));
      flashToast('已卸载该 BYOC 存储桶配置');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '卸载失败');
    }
  };

  const handleCheckout = async () => {
    if (!token) return;
    setErrorMsg(null);
    try {
      const res = await apiClient.billingCheckout(token, {
        plan_tier: checkoutTier,
        payment_channel: checkoutChannel,
        seats: checkoutSeats,
      });
      setBilling(res.billing);
      setInvoices((prev) => [res.invoice, ...prev]);
      flashToast(
        `支付成功！账单号 ${res.invoice.invoice_no}（¥${res.invoice.amount_cny.toLocaleString('zh-CN')}），配额已实时生效`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '在线结账失败');
    }
  };

  const handleExportAuditCsv = async () => {
    if (!token) return;
    setErrorMsg(null);
    try {
      const csv = await apiClient.exportAuditLogsCsv(token);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `episcope_audit_logs_${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      flashToast('已导出全量不可变合规审计日志 CSV');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '导出审计日志失败');
    }
  };

  const handleCreateInvite = async () => {
    if (!token || !inviteEmail.trim()) return;
    setErrorMsg(null);
    try {
      const created = await apiClient.createOrgInvite(token, {
        email: inviteEmail.trim(),
        role: inviteRole,
      });
      setInvites((prev) => [created, ...prev]);
      setInviteEmail('');
      flashToast(`已生成 7 天有效邀请码 (${created.token})，可发送给同事注册加入`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '生成邀请失败');
    }
  };

  const handleRoleChange = async (memberId: string, nextRole: UserRole) => {
    if (!token) return;
    setErrorMsg(null);
    try {
      const updated = await apiClient.updateMemberRole(token, memberId, nextRole);
      setMembers((prev) => prev.map((m) => (m.id === memberId ? updated : m)));
      flashToast(`已将 ${updated.username} 的角色更新为 ${nextRole}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '更新角色失败');
    }
  };

  const handleRemoveMember = async (memberId: string) => {
    if (!token) return;
    setErrorMsg(null);
    try {
      await apiClient.removeOrgMember(token, memberId);
      setMembers((prev) => prev.filter((m) => m.id !== memberId));
      flashToast('已将该成员移出当前企业租户');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '移出成员失败');
    }
  };

  const handleSaveSso = async () => {
    if (!token || !ssoIssuer.trim() || !ssoClientId.trim()) return;
    setErrorMsg(null);
    try {
      const saved = await apiClient.updateSsoConfig(token, {
        enabled: ssoEnabled,
        provider: ssoProvider,
        issuer_url: ssoIssuer.trim(),
        client_id: ssoClientId.trim(),
        client_secret: ssoSecret.trim(),
        allowed_domains: ssoDomains
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean),
      });
      setSsoCfg(saved);
      setSsoSecret('');
      flashToast(`企业 OIDC SSO（${saved.provider}）配置已加密保存`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存 SSO 配置失败');
    }
  };

  const handleTestSsoUrl = async () => {
    if (!org) return;
    setErrorMsg(null);
    try {
      const res = await apiClient.getSsoAuthorizeUrl(org.slug);
      setSsoTestUrl(res.authorize_url);
      flashToast('已成功生成带签名 State 的标准 OIDC 授权跳转链接');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '生成 OIDC 链接失败');
    }
  };

  const usage = billing?.usage;
  const org = billing?.organization;
  const licenseInfo = billing?.license_info;

  return (
    <div className="fixed inset-0 z-[200] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-5xl max-h-[88vh] flex flex-col rounded-xl bg-surface-900 border border-surface-600 shadow-2xl shadow-black/80 overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 bg-surface-950 border-b border-surface-700 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-md bg-violet-500/15 border border-violet-500/40 flex items-center justify-center">
              <Building2 className="w-4 h-4 text-violet-400" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-100">
                  企业控制中心 · 租户、机队与商业计费
                </h2>
                {org && (
                  <span
                    className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded border ${TIER_BADGE[org.plan_tier]}`}
                  >
                    {org.plan_tier}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-zinc-400">
                多租户组织隔离 · 机器人机队资产 · Scoped API Keys · 真实用量计费 · 离线 License 授权
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void refreshAll()}
              className="p-1.5 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-zinc-400 hover:text-zinc-100"
              title="刷新数据"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭企业中心"
              className="p-1.5 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-zinc-400 hover:text-zinc-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="px-5 bg-surface-950/60 border-b border-surface-700 flex items-center gap-1">
          {[
            { id: 'org' as const, label: '组织与机队', icon: Cpu },
            { id: 'team' as const, label: '成员与 SSO', icon: Users },
            { id: 'keys' as const, label: 'API Keys 密钥', icon: KeyRound },
            { id: 'billing' as const, label: '用量与订阅计费', icon: CreditCard },
            { id: 'byoc' as const, label: 'BYOC 自有云存储', icon: HardDrive },
            { id: 'license' as const, label: '私有化 License 授权', icon: ShieldCheck },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-2.5 text-xs font-medium border-b-2 transition-colors ${
                  active
                    ? 'border-violet-500 text-violet-200'
                    : 'border-transparent text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Status banners */}
        {errorMsg && (
          <div className="mx-5 mt-3 px-3 py-2 rounded bg-rose-500/15 border border-rose-500/40 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}
        {toastMsg && (
          <div className="mx-5 mt-3 px-3 py-2 rounded bg-emerald-500/15 border border-emerald-500/40 text-xs text-emerald-200 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>{toastMsg}</span>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {mode !== 'api' || !token ? (
            <div className="py-12 text-center text-xs text-zinc-400">
              当前处于离线演示模式。请连接后端 API 并登录账号以管理企业组织、API Keys 与订阅计费。
            </div>
          ) : (
            <>
              {/* TAB 1: ORG, PROJECTS & DEVICE FLEET */}
              {tab === 'org' && (
                <div className="space-y-4">
                  {org && (
                    <div className="p-3.5 rounded-lg bg-surface-950 border border-surface-700 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="text-[11px] text-zinc-500">当前活跃企业租户 (Organization)</div>
                        <div className="flex items-center gap-2 mt-0.5">
                          <span className="text-sm font-semibold text-zinc-100">{org.name}</span>
                          <span className="text-[11px] font-mono text-zinc-400">@{org.slug}</span>
                          {org.has_license && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                              已激活离线 License
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-4 text-xs font-mono">
                        <div>
                          <div className="text-[10px] text-zinc-500">项目数</div>
                          <div className="text-zinc-100 font-semibold">{projects.length}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-zinc-500">注册机台</div>
                          <div className="text-zinc-100 font-semibold">{devices.length} 台</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-zinc-500">席位配额</div>
                          <div className="text-zinc-100 font-semibold">
                            {usage?.seats_used ?? 0} / {org.seat_limit}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {/* Projects Card */}
                    <div className="rounded-lg bg-surface-950/70 border border-surface-700 p-3.5 flex flex-col gap-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                          <FolderKanban className="w-3.5 h-3.5 text-violet-400" />
                          <span>数据项目空间 (Projects)</span>
                        </div>
                        <span className="text-[10px] font-mono text-zinc-500">
                          {projects.length} 个项目
                        </span>
                      </div>

                      {canManageAssets && (
                        <div className="grid grid-cols-12 gap-1.5">
                          <input
                            type="text"
                            value={projName}
                            onChange={(e) => setProjName(e.target.value)}
                            placeholder="项目名称（如：人形抓杯产线）"
                            className="col-span-5 rounded bg-surface-900 border border-surface-700 px-2 py-1 text-[11px] text-zinc-100 focus:outline-none focus:border-violet-500"
                          />
                          <input
                            type="text"
                            value={projSlug}
                            onChange={(e) => setProjSlug(e.target.value)}
                            placeholder="slug 如 cup-line"
                            className="col-span-3 rounded bg-surface-900 border border-surface-700 px-2 py-1 text-[11px] font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
                          />
                          <select
                            value={projRobot}
                            onChange={(e) => setProjRobot(e.target.value)}
                            className="col-span-2 rounded bg-surface-900 border border-surface-700 px-1.5 py-1 text-[11px] text-zinc-200"
                          >
                            <option value="franka_panda">Franka</option>
                            <option value="aloha_bimanual">ALOHA</option>
                            <option value="humanoid_hand">人形手</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => void handleCreateProject()}
                            className="col-span-2 inline-flex items-center justify-center gap-1 rounded bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-medium"
                          >
                            <Plus className="w-3 h-3" /> 新建
                          </button>
                        </div>
                      )}

                      <div className="space-y-1.5 max-h-60 overflow-y-auto">
                        {projects.map((p) => (
                          <div
                            key={p.id}
                            className="p-2.5 rounded bg-surface-900 border border-surface-700/80 flex items-start justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-zinc-100 truncate">
                                {p.name}
                              </div>
                              <div className="text-[10.5px] text-zinc-400 truncate mt-0.5">
                                {p.description || '具身数据采集与质检项目'}
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-surface-850 text-violet-300 border border-surface-700">
                                {p.default_robot_type}
                              </span>
                              <div className="text-[9.5px] font-mono text-zinc-500 mt-1">
                                /{p.slug}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Devices Fleet Card */}
                    <div className="rounded-lg bg-surface-950/70 border border-surface-700 p-3.5 flex flex-col gap-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                          <Cpu className="w-3.5 h-3.5 text-emerald-400" />
                          <span>采集机台机队 (Device Fleet)</span>
                        </div>
                        <span className="text-[10px] font-mono text-zinc-500">
                          {devices.filter((d) => d.status === 'online').length} 在线 / {devices.length} 总数
                        </span>
                      </div>

                      {canManageAssets && (
                        <div className="grid grid-cols-12 gap-1.5">
                          <input
                            type="text"
                            value={devSn}
                            onChange={(e) => setDevSn(e.target.value)}
                            placeholder="序列号 PANDA-04"
                            className="col-span-3 rounded bg-surface-900 border border-surface-700 px-2 py-1 text-[11px] font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
                          />
                          <input
                            type="text"
                            value={devName}
                            onChange={(e) => setDevName(e.target.value)}
                            placeholder="机台名称"
                            className="col-span-4 rounded bg-surface-900 border border-surface-700 px-2 py-1 text-[11px] text-zinc-100 focus:outline-none focus:border-violet-500"
                          />
                          <input
                            type="text"
                            value={devModel}
                            onChange={(e) => setDevModel(e.target.value)}
                            placeholder="机型"
                            className="col-span-2 rounded bg-surface-900 border border-surface-700 px-1.5 py-1 text-[11px] font-mono text-zinc-200"
                          />
                          <input
                            type="text"
                            value={devFw}
                            onChange={(e) => setDevFw(e.target.value)}
                            placeholder="固件"
                            className="col-span-1 rounded bg-surface-900 border border-surface-700 px-1 py-1 text-[10px] font-mono text-zinc-300"
                          />
                          <button
                            type="button"
                            onClick={() => void handleRegisterDevice()}
                            className="col-span-2 inline-flex items-center justify-center gap-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium"
                          >
                            <Plus className="w-3 h-3" /> 注册
                          </button>
                        </div>
                      )}

                      <div className="space-y-1.5 max-h-60 overflow-y-auto">
                        {devices.map((d) => (
                          <div
                            key={d.id}
                            className="p-2.5 rounded bg-surface-900 border border-surface-700/80 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`w-2 h-2 rounded-full shrink-0 ${
                                    d.status === 'online'
                                      ? 'bg-emerald-400'
                                      : d.status === 'idle'
                                        ? 'bg-amber-400'
                                        : 'bg-zinc-600'
                                  }`}
                                />
                                <span className="text-xs font-medium text-zinc-100 truncate">
                                  {d.name}
                                </span>
                                <span className="text-[10px] font-mono text-zinc-400">
                                  ({d.serial_number})
                                </span>
                              </div>
                              <div className="text-[10px] font-mono text-zinc-500 mt-0.5">
                                {d.robot_model} · {d.firmware_version} · 最近心跳：
                                {formatTime(d.last_seen_at)}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleHeartbeat(d.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-[10.5px] text-emerald-300 shrink-0"
                            >
                              <Activity className="w-3 h-3" /> 心跳
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB: TEAM MEMBERS, INVITES & ENTERPRISE OIDC SSO */}
              {tab === 'team' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                    {/* Left: Members & Invite */}
                    <div className="lg:col-span-7 p-4 rounded-lg bg-surface-950/70 border border-surface-700 space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                          <Users className="w-3.5 h-3.5 text-violet-400" />
                          <span>企业成员管理与席位邀请 ({members.length} 人)</span>
                        </div>
                      </div>

                      {isAdmin && (
                        <div className="grid grid-cols-12 gap-2">
                          <input
                            type="email"
                            value={inviteEmail}
                            onChange={(e) => setInviteEmail(e.target.value)}
                            placeholder="输入同事工作邮箱..."
                            className="col-span-6 rounded bg-surface-900 border border-surface-700 px-2.5 py-1.5 text-xs text-zinc-100"
                          />
                          <select
                            value={inviteRole}
                            onChange={(e) => setInviteRole(e.target.value as UserRole)}
                            className="col-span-3 rounded bg-surface-900 border border-surface-700 px-2 py-1.5 text-xs text-zinc-200"
                          >
                            <option value="reviewer">质检工程师</option>
                            <option value="algorithm">算法研究员</option>
                            <option value="admin">管理员</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => void handleCreateInvite()}
                            className="col-span-3 rounded bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium py-1.5"
                          >
                            生成邀请码
                          </button>
                        </div>
                      )}

                      <div className="space-y-1.5 max-h-48 overflow-y-auto">
                        {members.map((m) => (
                          <div
                            key={m.id}
                            className="p-2.5 rounded bg-surface-900 border border-surface-700/80 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="font-medium text-zinc-100 truncate">{m.username}</div>
                              <div className="text-[11px] font-mono text-zinc-400 truncate">
                                {m.email}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <select
                                disabled={!isAdmin || m.user_id === user?.id}
                                value={m.role}
                                onChange={(e) => void handleRoleChange(m.id, e.target.value as UserRole)}
                                className="rounded bg-surface-850 border border-surface-700 px-2 py-1 text-[11px] text-zinc-200 disabled:opacity-60"
                              >
                                <option value="admin">管理员</option>
                                <option value="reviewer">质检工程师</option>
                                <option value="algorithm">算法研究员</option>
                              </select>
                              {isAdmin && m.user_id !== user?.id && (
                                <button
                                  type="button"
                                  onClick={() => void handleRemoveMember(m.id)}
                                  className="p-1 rounded bg-surface-850 hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300 border border-surface-700"
                                  title="移出组织"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>

                      {invites.length > 0 && (
                        <div className="pt-2 border-t border-surface-700 space-y-1.5">
                          <div className="text-[11px] font-medium text-zinc-400">
                            待接受的邀请码（点击复制发给同事在登录框输入加入）
                          </div>
                          {invites.map((inv) => (
                            <div
                              key={inv.id}
                              className="px-2.5 py-1.5 rounded bg-surface-900 border border-surface-700 flex items-center justify-between gap-2 text-[11px]"
                            >
                              <span className="font-mono text-zinc-200 truncate">
                                {inv.email} · {inv.invite_role}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  void navigator.clipboard.writeText(inv.token);
                                  flashToast(`已复制邀请码 ${inv.token}`);
                                }}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-violet-500/20 text-violet-200 border border-violet-500/40 font-mono shrink-0"
                              >
                                <Copy className="w-3 h-3" /> {inv.token.slice(0, 14)}…
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Right: Enterprise OIDC SSO */}
                    <div className="lg:col-span-5 p-4 rounded-lg bg-surface-950/70 border border-surface-700 space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="text-xs font-semibold text-zinc-100">
                          企业 OIDC / OAuth2 单点登录 (SSO)
                        </div>
                        <span
                          className={`text-[10.5px] px-2 py-0.5 rounded border ${
                            ssoCfg?.enabled
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                              : 'bg-surface-850 text-zinc-400 border-surface-700'
                          }`}
                        >
                          {ssoCfg?.enabled ? '已启用' : '未启用'}
                        </span>
                      </div>

                      <div className="space-y-2 text-xs">
                        <select
                          value={ssoProvider}
                          onChange={(e) => setSsoProvider(e.target.value)}
                          className="w-full rounded bg-surface-900 border border-surface-700 px-2.5 py-1.5 text-zinc-200"
                        >
                          <option value="feishu">飞书企业 SSO (Feishu OIDC)</option>
                          <option value="dingtalk">钉钉企业 SSO (DingTalk)</option>
                          <option value="okta">Okta / Azure AD Enterprise</option>
                          <option value="github">GitHub Enterprise OAuth2</option>
                          <option value="custom_oidc">标准 OIDC 2.0 自定义身份源</option>
                        </select>
                        <input
                          type="text"
                          value={ssoIssuer}
                          onChange={(e) => setSsoIssuer(e.target.value)}
                          placeholder="Issuer URL (https://...)"
                          className="w-full rounded bg-surface-900 border border-surface-700 px-2.5 py-1.5 font-mono text-zinc-100"
                        />
                        <input
                          type="text"
                          value={ssoClientId}
                          onChange={(e) => setSsoClientId(e.target.value)}
                          placeholder="Client ID"
                          className="w-full rounded bg-surface-900 border border-surface-700 px-2.5 py-1.5 font-mono text-zinc-100"
                        />
                        <input
                          type="password"
                          value={ssoSecret}
                          onChange={(e) => setSsoSecret(e.target.value)}
                          placeholder={
                            ssoCfg?.has_client_secret
                              ? '已加密保存 Secret（留空则保持不变）'
                              : 'Client Secret（Fernet 加密保存）'
                          }
                          className="w-full rounded bg-surface-900 border border-surface-700 px-2.5 py-1.5 font-mono text-zinc-100"
                        />
                        <input
                          type="text"
                          value={ssoDomains}
                          onChange={(e) => setSsoDomains(e.target.value)}
                          placeholder="允许的企业邮箱域名（逗号分隔，如 acme.ai）"
                          className="w-full rounded bg-surface-900 border border-surface-700 px-2.5 py-1.5 font-mono text-zinc-100"
                        />
                        <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={ssoEnabled}
                            onChange={(e) => setSsoEnabled(e.target.checked)}
                            className="accent-violet-500"
                          />
                          <span>启用企业 OIDC 单点登录与自动 JIT 成员建号</span>
                        </label>
                      </div>

                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={!isAdmin}
                          onClick={() => void handleSaveSso()}
                          className="flex-1 py-1.5 rounded bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-white text-xs font-medium"
                        >
                          保存 SSO 配置
                        </button>
                        <button
                          type="button"
                          disabled={!ssoCfg?.enabled}
                          onClick={() => void handleTestSsoUrl()}
                          className="px-3 py-1.5 rounded bg-surface-850 hover:bg-surface-800 disabled:opacity-40 border border-surface-700 text-zinc-200 text-xs"
                        >
                          测试授权链
                        </button>
                      </div>

                      {ssoTestUrl && (
                        <div className="p-2 rounded bg-surface-900 border border-emerald-500/35 text-[11px] font-mono text-emerald-300 break-all">
                          {ssoTestUrl}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 2: SCOPED API KEYS */}
              {tab === 'keys' && (
                <div className="space-y-4">
                  <div className="p-4 rounded-lg bg-surface-950 border border-surface-700 space-y-3">
                    <div className="text-xs font-semibold text-zinc-100">
                      签发新的 Scoped API Key（用于 `episcope-sdk`、数采机台与 CI/CD 训练管线）
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-2">
                      <input
                        type="text"
                        value={keyName}
                        onChange={(e) => setKeyName(e.target.value)}
                        placeholder="密钥用途备注（如：产线 1 号自动上传 Agent / PyTorch 训练集群）"
                        className="md:col-span-7 rounded bg-surface-900 border border-surface-700 px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                      />
                      <select
                        value={keyDays}
                        onChange={(e) => setKeyDays(Number(e.target.value))}
                        className="md:col-span-3 rounded bg-surface-900 border border-surface-700 px-2 py-1.5 text-xs text-zinc-200"
                      >
                        <option value={30}>有效期：30 天</option>
                        <option value={90}>有效期：90 天</option>
                        <option value={365}>有效期：365 天</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => void handleCreateApiKey()}
                        className="md:col-span-2 inline-flex items-center justify-center gap-1 rounded bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium py-1.5"
                      >
                        <KeyRound className="w-3.5 h-3.5" /> 生成密钥
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {ALL_SCOPES.map((sc) => {
                        const checked = selectedScopes.includes(sc.id);
                        return (
                          <button
                            key={sc.id}
                            type="button"
                            onClick={() =>
                              setSelectedScopes((prev) =>
                                checked ? prev.filter((x) => x !== sc.id) : [...prev, sc.id],
                              )
                            }
                            className={`px-2 py-1 rounded border text-[10.5px] font-mono transition-colors ${
                              checked
                                ? 'bg-violet-500/20 border-violet-500/50 text-violet-200'
                                : 'bg-surface-900 border-surface-700 text-zinc-400 hover:text-zinc-200'
                            }`}
                          >
                            {checked ? '✓ ' : '+ '}
                            {sc.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {newlyIssuedKey && (
                    <div className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/40 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-emerald-300">
                          密钥明文仅展示一次（服务端仅存 SHA-256 哈希），请立即复制保存：
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(newlyIssuedKey);
                            setCopiedKey(true);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px]"
                        >
                          {copiedKey ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          <span>{copiedKey ? '已复制' : '复制密钥'}</span>
                        </button>
                      </div>
                      <div className="p-2 rounded bg-surface-950 font-mono text-xs text-emerald-200 break-all border border-emerald-500/30">
                        {newlyIssuedKey}
                      </div>
                      <div className="text-[10.5px] font-mono text-zinc-400">
                        调用示例：<code>curl -H &quot;X-API-Key: {newlyIssuedKey}&quot; /api/v1/episodes</code>
                      </div>
                    </div>
                  )}

                  <div className="rounded-lg border border-surface-700 overflow-hidden">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="bg-surface-950 text-[10.5px] text-zinc-400 border-b border-surface-700">
                        <tr>
                          <th className="px-3 py-2 font-medium">名称</th>
                          <th className="px-3 py-2 font-medium">前缀</th>
                          <th className="px-3 py-2 font-medium">权限 Scopes</th>
                          <th className="px-3 py-2 font-medium">最近使用</th>
                          <th className="px-3 py-2 font-medium">状态</th>
                          <th className="px-3 py-2 font-medium text-right">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-surface-800 bg-surface-900/60">
                        {apiKeys.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="px-3 py-8 text-center text-zinc-500">
                              暂无 API Key，可在上方生成用于 Python SDK 或数采机台鉴权的密钥。
                            </td>
                          </tr>
                        ) : (
                          apiKeys.map((k) => {
                            const revoked = Boolean(k.revoked_at);
                            return (
                              <tr key={k.id} className="hover:bg-surface-850/50">
                                <td className="px-3 py-2 text-zinc-100 font-medium">{k.name}</td>
                                <td className="px-3 py-2 font-mono text-zinc-300">
                                  {k.key_prefix}••••••••
                                </td>
                                <td className="px-3 py-2">
                                  <div className="flex flex-wrap gap-1">
                                    {k.scopes.map((sc) => (
                                      <span
                                        key={sc}
                                        className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-surface-850 text-zinc-300 border border-surface-700"
                                      >
                                        {sc}
                                      </span>
                                    ))}
                                  </div>
                                </td>
                                <td className="px-3 py-2 font-mono text-[11px] text-zinc-400">
                                  {formatTime(k.last_used_at)}
                                </td>
                                <td className="px-3 py-2">
                                  {revoked ? (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30">
                                      已吊销
                                    </span>
                                  ) : (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                      有效
                                    </span>
                                  )}
                                </td>
                                <td className="px-3 py-2 text-right">
                                  {!revoked && (
                                    <button
                                      type="button"
                                      onClick={() => void handleRevokeKey(k.id)}
                                      className="px-2 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 text-[10.5px]"
                                    >
                                      吊销
                                    </button>
                                  )}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* TAB 3: REAL USAGE METERING & BILLING PLANS */}
              {tab === 'billing' && billing && usage && org && (
                <div className="space-y-5">
                  {/* Usage Metering Summary */}
                  <div className="p-4 rounded-lg bg-surface-950 border border-surface-700 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-zinc-100">
                          实时资源计量与账单预估（账期：{usage.billing_period}）
                        </div>
                        <div className="text-[11px] text-zinc-400 mt-0.5">
                          实时统计数据库活跃席位、入湖存储字节数、EpiCopilot AI 质检 Trace 次数与机台数
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-[10px] text-zinc-500">本期预估月费</div>
                        <div className="text-lg font-mono font-bold text-violet-300">
                          ¥{usage.estimated_monthly_cny.toLocaleString('zh-CN')}
                          <span className="text-[11px] font-normal text-zinc-400"> / 月</span>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                      {[
                        {
                          label: '团队席位',
                          val: `${usage.seats_used} / ${usage.seat_limit} 人`,
                          pct: Math.min((usage.seats_used / Math.max(usage.seat_limit, 1)) * 100, 100),
                          bar: 'bg-violet-500',
                        },
                        {
                          label: '云端存储用量',
                          val: `${usage.storage_gb_used.toFixed(3)} / ${usage.storage_gb_limit} GB`,
                          pct: Math.min(
                            (usage.storage_gb_used / Math.max(usage.storage_gb_limit, 1)) * 100,
                            100,
                          ),
                          bar: 'bg-sky-500',
                        },
                        {
                          label: 'EpiCopilot AI 质检',
                          val: `${usage.ai_calls_used} / ${usage.ai_quota_monthly} 次`,
                          pct: Math.min(
                            (usage.ai_calls_used / Math.max(usage.ai_quota_monthly, 1)) * 100,
                            100,
                          ),
                          bar: 'bg-emerald-500',
                        },
                        {
                          label: '机队与轨迹规模',
                          val: `${usage.devices_count} 台 · ${usage.episodes_count} 条轨迹`,
                          pct: Math.min(usage.devices_count * 12, 100),
                          bar: 'bg-amber-500',
                        },
                      ].map((m) => (
                        <div
                          key={m.label}
                          className="p-2.5 rounded bg-surface-900 border border-surface-700/80 space-y-1.5"
                        >
                          <div className="text-[10.5px] text-zinc-400">{m.label}</div>
                          <div className="text-xs font-mono font-semibold text-zinc-100">
                            {m.val}
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-surface-800 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${m.bar}`}
                              style={{ width: `${Math.max(m.pct, 4)}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* 4-Tier Commercial Pricing Matrix */}
                  <div>
                    <div className="flex items-center justify-between mb-2.5">
                      <div className="text-xs font-semibold text-zinc-100">
                        EpiScope 商业化套餐矩阵（PLG 自助订阅 + 私有化交付）
                      </div>
                      {!isAdmin && (
                        <span className="text-[11px] text-amber-300">
                          仅管理员 (Admin) 角色可变更租户订阅套餐
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                      {billing.plans.map((plan) => {
                        const isCurrent = org.plan_tier === plan.tier;
                        return (
                          <div
                            key={plan.tier}
                            className={`p-3.5 rounded-lg border flex flex-col justify-between gap-3 ${
                              isCurrent
                                ? 'bg-violet-500/10 border-violet-500/60 shadow-lg shadow-violet-950/30'
                                : 'bg-surface-950/70 border-surface-700'
                            }`}
                          >
                            <div className="space-y-2">
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-xs font-semibold text-zinc-100">
                                  {plan.display_name}
                                </span>
                                {isCurrent && (
                                  <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-violet-500 text-white font-medium">
                                    当前方案
                                  </span>
                                )}
                              </div>
                              <div className="text-sm font-mono font-bold text-violet-300">
                                {plan.price_label}
                              </div>
                              <ul className="space-y-1.5 pt-1 border-t border-surface-800">
                                {plan.features.map((feat) => (
                                  <li
                                    key={feat}
                                    className="text-[11px] text-zinc-300 flex items-start gap-1.5"
                                  >
                                    <Check className="w-3 h-3 text-emerald-400 shrink-0 mt-0.5" />
                                    <span>{feat}</span>
                                  </li>
                                ))}
                              </ul>
                            </div>

                            <button
                              type="button"
                              disabled={isCurrent || !isAdmin}
                              onClick={() => void handleChangePlan(plan.tier)}
                              className={`w-full py-1.5 rounded text-xs font-medium transition-colors ${
                                isCurrent
                                  ? 'bg-surface-800 text-zinc-500 cursor-default'
                                  : isAdmin
                                    ? 'bg-violet-600 hover:bg-violet-500 text-white'
                                    : 'bg-surface-850 text-zinc-500 cursor-not-allowed'
                              }`}
                            >
                              {isCurrent ? '当前生效中' : '切换至此方案'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Commercial Checkout & Invoice History + Compliance Audit Export */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                    <div className="lg:col-span-7 p-4 rounded-lg bg-surface-950/70 border border-surface-700 space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                          <Receipt className="w-3.5 h-3.5 text-emerald-400" />
                          <span>自助订阅结账与历史账单（支付宝 / 微信 / Stripe）</span>
                        </div>
                      </div>

                      {isAdmin && (
                        <div className="grid grid-cols-12 gap-2">
                          <select
                            value={checkoutTier}
                            onChange={(e) => setCheckoutTier(e.target.value as PlanTier)}
                            className="col-span-3 rounded bg-surface-900 border border-surface-700 px-2 py-1.5 text-[11px] text-zinc-200"
                          >
                            <option value="pro">Pro (¥199/席)</option>
                            <option value="team">Team (¥499/席)</option>
                            <option value="enterprise">Enterprise</option>
                          </select>
                          <input
                            type="number"
                            min={1}
                            max={500}
                            value={checkoutSeats}
                            onChange={(e) => setCheckoutSeats(Math.max(1, Number(e.target.value)))}
                            className="col-span-2 rounded bg-surface-900 border border-surface-700 px-2 py-1.5 text-[11px] font-mono text-zinc-100"
                            title="购买席位数"
                          />
                          <select
                            value={checkoutChannel}
                            onChange={(e) =>
                              setCheckoutChannel(
                                e.target.value as 'alipay' | 'wechat_pay' | 'stripe' | 'bank_wire',
                              )
                            }
                            className="col-span-4 rounded bg-surface-900 border border-surface-700 px-2 py-1.5 text-[11px] text-zinc-200"
                          >
                            <option value="alipay">支付宝 Alipay</option>
                            <option value="wechat_pay">微信支付 WeChat Pay</option>
                            <option value="stripe">Stripe 国际信用卡</option>
                            <option value="bank_wire">对公转账（开具专票）</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => void handleCheckout()}
                            className="col-span-3 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium py-1.5"
                          >
                            立即支付开通
                          </button>
                        </div>
                      )}

                      <div className="space-y-1.5 max-h-32 overflow-y-auto">
                        {invoices.length === 0 ? (
                          <div className="text-[11px] text-zinc-500 py-2">
                            暂无已支付账单记录；管理员可在上方模拟发起支付宝 / Stripe 订阅结账。
                          </div>
                        ) : (
                          invoices.map((inv) => (
                            <div
                              key={inv.id}
                              className="px-2.5 py-1.5 rounded bg-surface-900 border border-surface-700/80 flex items-center justify-between text-[11px]"
                            >
                              <div className="flex items-center gap-2 font-mono">
                                <span className="text-zinc-100">{inv.invoice_no}</span>
                                <span className="text-violet-300 uppercase">{inv.plan_tier}</span>
                                <span className="text-zinc-400">{inv.seats} 席位</span>
                              </div>
                              <div className="flex items-center gap-2 font-mono">
                                <span className="text-emerald-300 font-semibold">
                                  ¥{inv.amount_cny.toLocaleString('zh-CN')}
                                </span>
                                <span className="text-[10px] px-1.5 py-0 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                                  已支付
                                </span>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>

                    <div className="lg:col-span-5 p-4 rounded-lg bg-surface-950/70 border border-surface-700 flex flex-col justify-between gap-3">
                      <div className="space-y-1">
                        <div className="text-xs font-semibold text-zinc-100">
                          SOC2 / 等保合规审计日志导出
                        </div>
                        <p className="text-[11px] text-zinc-400 leading-relaxed">
                          导出全量不可变质检状态流转、数据入库与操作员审计记录（UTF-8 BOM CSV，可直接用 Excel 或 SIEM 安全审计系统打开）。
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={!isAdmin}
                        onClick={() => void handleExportAuditCsv()}
                        className="w-full inline-flex items-center justify-center gap-1.5 py-2 rounded bg-surface-850 hover:bg-surface-800 disabled:opacity-40 border border-surface-600 text-xs text-zinc-100 font-medium"
                      >
                        <Download className="w-3.5 h-3.5 text-violet-400" />
                        <span>导出全量合规审计日志 (.CSV)</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 5: BYOC CUSTOMER CLOUD STORAGE */}
              {tab === 'byoc' && (
                <div className="space-y-4">
                  <div className="p-4 rounded-lg bg-surface-950 border border-surface-700 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                        <HardDrive className="w-4 h-4 text-sky-400" />
                        <span>BYOC（Bring Your Own Cloud）客户自有对象存储直连</span>
                      </div>
                      <span className="text-[10.5px] px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/35">
                        数据零拷贝 · 永不出客户 VPC
                      </span>
                    </div>
                    <p className="text-[11px] text-zinc-400">
                      支持直连企业自有的阿里云 OSS / AWS S3 / 私有 MinIO 存储桶：EpiScope 仅保存元数据索引并下发临时 Range 签名，原始 TB 级录包与视频始终留存在客户云账号内。
                    </p>
                  </div>

                  {isAdmin && (
                    <div className="p-4 rounded-lg bg-surface-950/70 border border-surface-700 space-y-2.5">
                      <div className="text-xs font-semibold text-zinc-200">挂载新的自有存储桶</div>
                      <div className="grid grid-cols-1 md:grid-cols-12 gap-2">
                        <input
                          type="text"
                          value={byocName}
                          onChange={(e) => setByocName(e.target.value)}
                          placeholder="配置名称（如：AWS 北美数采桶）"
                          className="md:col-span-4 rounded bg-surface-900 border border-surface-700 px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                        />
                        <select
                          value={byocProvider}
                          onChange={(e) => setByocProvider(e.target.value as ByocProvider)}
                          className="md:col-span-3 rounded bg-surface-900 border border-surface-700 px-2 py-1.5 text-xs text-zinc-200"
                        >
                          <option value="aliyun_oss">阿里云 OSS</option>
                          <option value="aws_s3">AWS S3</option>
                          <option value="minio">私有化 MinIO</option>
                          <option value="gcs">Google Cloud Storage</option>
                        </select>
                        <input
                          type="text"
                          value={byocBucketName}
                          onChange={(e) => setByocBucketName(e.target.value)}
                          placeholder="Bucket 名称（小写字母数字）"
                          className="md:col-span-3 rounded bg-surface-900 border border-surface-700 px-2.5 py-1.5 text-xs font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
                        />
                        <input
                          type="text"
                          value={byocRegion}
                          onChange={(e) => setByocRegion(e.target.value)}
                          placeholder="Region"
                          className="md:col-span-2 rounded bg-surface-900 border border-surface-700 px-2 py-1.5 text-xs font-mono text-zinc-100"
                        />
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-12 gap-2">
                        <input
                          type="text"
                          value={byocEndpoint}
                          onChange={(e) => setByocEndpoint(e.target.value)}
                          placeholder="Endpoint URL (https://...)"
                          className="md:col-span-5 rounded bg-surface-900 border border-surface-700 px-2.5 py-1.5 text-xs font-mono text-zinc-100"
                        />
                        <input
                          type="text"
                          value={byocAk}
                          onChange={(e) => setByocAk(e.target.value)}
                          placeholder="Access Key ID"
                          className="md:col-span-3 rounded bg-surface-900 border border-surface-700 px-2.5 py-1.5 text-xs font-mono text-zinc-100"
                        />
                        <input
                          type="password"
                          value={byocSk}
                          onChange={(e) => setByocSk(e.target.value)}
                          placeholder="Secret Access Key"
                          className="md:col-span-2 rounded bg-surface-900 border border-surface-700 px-2.5 py-1.5 text-xs font-mono text-zinc-100"
                        />
                        <button
                          type="button"
                          onClick={() => void handleCreateByoc()}
                          className="md:col-span-2 inline-flex items-center justify-center gap-1 rounded bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium py-1.5"
                        >
                          <Plus className="w-3.5 h-3.5" /> 挂载桶
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="space-y-2.5">
                    {byocBuckets.map((b) => (
                      <div
                        key={b.id}
                        className={`p-3.5 rounded-lg border space-y-2 ${
                          b.is_active
                            ? 'bg-sky-500/10 border-sky-500/50'
                            : 'bg-surface-950/70 border-surface-700'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-zinc-100">{b.name}</span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-850 text-sky-300 border border-surface-700">
                              {PROVIDER_LABELS[b.provider]}
                            </span>
                            {b.is_active && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                                当前默认主存储
                              </span>
                            )}
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded border ${
                                b.last_test_status === 'healthy'
                                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                                  : 'bg-surface-850 text-zinc-400 border-surface-700'
                              }`}
                            >
                              {b.last_test_status === 'healthy' ? '连通正常' : '待探测'}
                            </span>
                          </div>

                          {isAdmin && (
                            <div className="flex items-center gap-1.5 text-[11px]">
                              <button
                                type="button"
                                onClick={() => void handleTestByoc(b.id)}
                                className="px-2 py-1 rounded bg-surface-850 hover:bg-surface-800 border border-surface-700 text-sky-300"
                              >
                                连通性校验
                              </button>
                              {!b.is_active && (
                                <button
                                  type="button"
                                  onClick={() => void handleActivateByoc(b.id)}
                                  className="px-2 py-1 rounded bg-violet-600 hover:bg-violet-500 text-white"
                                >
                                  设为默认
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleDeleteByoc(b.id)}
                                className="p-1 rounded bg-surface-850 hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300 border border-surface-700"
                                title="卸载存储桶"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </div>

                        <div className="text-[11px] font-mono text-zinc-400 flex flex-wrap gap-x-4 gap-y-1">
                          <span>Bucket: {b.bucket_name}</span>
                          <span>Region: {b.region}</span>
                          <span>Endpoint: {b.endpoint_url}</span>
                          <span>AK: {b.access_key_masked}</span>
                        </div>
                        {b.last_test_message && (
                          <div className="text-[11px] text-zinc-300">{b.last_test_message}</div>
                        )}
                        {byocCaps[b.id] && byocCaps[b.id].length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {byocCaps[b.id].map((cap) => (
                              <span
                                key={cap}
                                className="text-[10px] px-1.5 py-0.5 rounded bg-surface-900 text-emerald-300 border border-emerald-500/30"
                              >
                                ✓ {cap}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* TAB 4: OFFLINE ENTERPRISE LICENSE */}
              {tab === 'license' && (
                <div className="space-y-4">
                  <div className="p-4 rounded-lg bg-surface-950 border border-surface-700 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <ShieldCheck className="w-4 h-4 text-amber-400" />
                        <span className="text-xs font-semibold text-zinc-100">
                          离线私有化 License 加密校验状态（Air-Gapped On-Prem）
                        </span>
                      </div>
                      {org?.has_license ? (
                        <span className="text-[10.5px] px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/40">
                          已激活企业授权
                        </span>
                      ) : (
                        <span className="text-[10.5px] px-2 py-0.5 rounded bg-surface-850 text-zinc-400 border border-surface-700">
                          未激活离线 License（当前为云端 SaaS 模式）
                        </span>
                      )}
                    </div>

                    {licenseInfo && !('error' in licenseInfo) ? (
                      <div className="mt-2 p-3 rounded bg-emerald-500/10 border border-emerald-500/35 grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                        <div>
                          <div className="text-[10px] text-zinc-400">授权企业实体</div>
                          <div className="font-semibold text-zinc-100 mt-0.5">
                            {String(licenseInfo.org_name ?? '-')}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-zinc-400">授权席位上限</div>
                          <div className="font-mono font-semibold text-emerald-300 mt-0.5">
                            {String(licenseInfo.max_seats ?? '-')} 席位
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-zinc-400">存储配额上限</div>
                          <div className="font-mono font-semibold text-emerald-300 mt-0.5">
                            {String(licenseInfo.storage_gb ?? '-')} GB
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-zinc-400">授权到期时间</div>
                          <div className="font-mono font-semibold text-zinc-100 mt-0.5">
                            {String(licenseInfo.expires_at ?? '').slice(0, 10)}
                          </div>
                        </div>
                        {Array.isArray(licenseInfo.features) && (
                          <div className="col-span-2 md:col-span-4 flex flex-wrap gap-1.5 pt-2 border-t border-emerald-500/20">
                            {(licenseInfo.features as string[]).map((f) => (
                              <span
                                key={f}
                                className="text-[10.5px] px-2 py-0.5 rounded bg-surface-900 text-emerald-300 border border-emerald-500/30"
                              >
                                ✓ {FEATURE_LABELS[f] ?? f}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : (
                      <p className="text-[11px] text-zinc-400">
                        私有化部署客户可在完全断网的机房内粘贴由 EpiScope 商务签发的{' '}
                        <code className="text-violet-300">EPILIC.&lt;payload&gt;.&lt;sig&gt;</code>{' '}
                        签名令牌，解锁企业级席位、BYOC 云存储、OIDC SSO 与 VLM 视觉质检集群。
                      </p>
                    )}
                  </div>

                  <div className="p-4 rounded-lg bg-surface-950/70 border border-surface-700 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs font-semibold text-zinc-200">
                        输入或粘贴 License Key
                      </label>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => void handleIssueDemoLicense()}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-[11px] text-amber-200"
                        >
                          <Sparkles className="w-3 h-3" /> 签发演示 Enterprise License
                        </button>
                      )}
                    </div>
                    <textarea
                      rows={3}
                      value={licenseInput}
                      onChange={(e) => setLicenseInput(e.target.value)}
                      placeholder="粘贴 EPILIC.xxxx.yyyy 签名密钥..."
                      className="w-full rounded bg-surface-900 border border-surface-700 px-3 py-2 text-xs font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
                    />
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-zinc-500">
                        校验机制：Ed25519 非对称公私钥签名 + 过期时间强校验（客户机房仅需公钥，杜绝私钥泄露伪造）
                      </span>
                      <button
                        type="button"
                        disabled={!isAdmin || !licenseInput.trim()}
                        onClick={() => void handleActivateLicense()}
                        className="px-4 py-1.5 rounded bg-violet-600 hover:bg-violet-500 disabled:bg-surface-800 disabled:text-zinc-500 text-white text-xs font-medium"
                      >
                        校验并激活 License
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
