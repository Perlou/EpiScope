import { useState } from 'react';
import { Building2, KeyRound, Shield, UserPlus, X } from 'lucide-react';
import type { PlanTier } from '@/services/apiClient';
import { DEMO_ACCOUNTS, useAuthStore } from '@/store/useAuthStore';
import { useEpisodeStore } from '@/store/useEpisodeStore';

export function LoginModal() {
  const show = useAuthStore((s) => s.showLoginModal);
  const setShow = useAuthStore((s) => s.setShowLoginModal);
  const user = useAuthStore((s) => s.user);
  const mode = useAuthStore((s) => s.mode);
  const authLoading = useAuthStore((s) => s.authLoading);
  const authError = useAuthStore((s) => s.authError);
  const quickLoginRole = useAuthStore((s) => s.quickLoginRole);
  const loginWithCredentials = useAuthStore((s) => s.loginWithCredentials);
  const registerOrganization = useAuthStore((s) => s.registerOrganization);
  const acceptInviteToken = useAuthStore((s) => s.acceptInviteToken);
  const switchMode = useAuthStore((s) => s.switchMode);
  const refreshCatalog = useEpisodeStore((s) => s.refreshCatalog);

  const [tab, setTab] = useState<'login' | 'register' | 'invite'>('login');
  const [email, setEmail] = useState('reviewer@episcope.dev');
  const [password, setPassword] = useState('EpiScope123!');

  // Self-serve signup state
  const [regOrg, setRegOrg] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regPlan, setRegPlan] = useState<PlanTier>('free');

  // Accept invite state
  const [invToken, setInvToken] = useState('');
  const [invName, setInvName] = useState('');
  const [invPass, setInvPass] = useState('');

  if (!show) return null;

  const handleQuickRole = async (role: 'admin' | 'reviewer' | 'algorithm') => {
    const ok = await quickLoginRole(role);
    if (ok) {
      await refreshCatalog();
    }
  };

  const handleSubmitLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await loginWithCredentials(email, password);
    if (ok) {
      await refreshCatalog();
    }
  };

  const handleSubmitRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regOrg.trim() || !regUsername.trim() || !regEmail.trim() || regPassword.length < 8) {
      return;
    }
    const ok = await registerOrganization({
      orgName: regOrg.trim(),
      username: regUsername.trim(),
      email: regEmail.trim(),
      password: regPassword,
      planTier: regPlan,
    });
    if (ok) {
      await refreshCatalog();
    }
  };

  const handleSubmitInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invToken.trim() || !invName.trim() || invPass.length < 8) return;
    const ok = await acceptInviteToken({
      token: invToken.trim(),
      username: invName.trim(),
      password: invPass,
    });
    if (ok) {
      await refreshCatalog();
    }
  };

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-xl bg-surface-900 border border-surface-600 shadow-2xl overflow-hidden">
        <div className="px-4 py-3 bg-surface-950 border-b border-surface-700 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <Shield className="w-4 h-4 text-violet-400" />
            <span>账号鉴权 · RBAC 角色与企业自助开户</span>
          </div>
          <button
            type="button"
            onClick={() => setShow(false)}
            className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-surface-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="px-4 bg-surface-950/60 border-b border-surface-700 flex gap-1">
          <button
            type="button"
            onClick={() => setTab('login')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
              tab === 'login'
                ? 'border-violet-500 text-violet-200'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Shield className="w-3.5 h-3.5" />
            <span>登录 / 切换角色</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('register')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
              tab === 'register'
                ? 'border-violet-500 text-violet-200'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>创建企业租户</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('invite')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
              tab === 'invite'
                ? 'border-violet-500 text-violet-200'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>接受邀请</span>
          </button>
        </div>

        {tab === 'login' ? (
          <div className="p-4 space-y-4">
            {/* Quick 1-click RBAC role switch */}
            <div>
              <div className="text-[11px] font-medium text-zinc-400 mb-2">
                一键切换演示账号（验证 Admin / Reviewer / Algorithm 权限隔离）
              </div>
              <div className="space-y-1.5">
                {DEMO_ACCOUNTS.map((acc) => {
                  const isCurrent = mode === 'api' && user?.email === acc.email;
                  return (
                    <button
                      key={acc.role}
                      type="button"
                      disabled={authLoading}
                      onClick={() => void handleQuickRole(acc.role)}
                      className={`w-full text-left px-3 py-2 rounded border transition-colors flex items-center justify-between ${
                        isCurrent
                          ? 'bg-violet-500/15 border-violet-500/50 text-zinc-100'
                          : 'bg-surface-850 border-surface-700 hover:border-surface-600 text-zinc-300'
                      }`}
                    >
                      <div>
                        <div className="text-xs font-medium">{acc.label}</div>
                        <div className="text-[10.5px] text-zinc-400 mt-0.5">{acc.desc}</div>
                      </div>
                      <span className="font-mono text-[10px] text-zinc-500">{acc.email}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Standard login form */}
            <form
              onSubmit={(e) => void handleSubmitLogin(e)}
              className="space-y-2.5 pt-2 border-t border-surface-700"
            >
              <div className="text-[11px] font-medium text-zinc-400">企业账号登录</div>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="邮箱"
                className="w-full rounded bg-surface-950 border border-surface-700 px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
              />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="密码"
                className="w-full rounded bg-surface-950 border border-surface-700 px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
              />
              {authError && <div className="text-xs text-rose-400">{authError}</div>}
              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    switchMode('offline_mock');
                    setShow(false);
                    void refreshCatalog();
                  }}
                  className="px-3 py-1.5 rounded bg-surface-800 hover:bg-surface-700 border border-surface-600 text-xs text-zinc-300"
                >
                  切换离线演示模式
                </button>
                <button
                  type="submit"
                  disabled={authLoading}
                  className="px-4 py-1.5 rounded bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-xs font-medium text-white"
                >
                  {authLoading ? '连接中...' : '登录'}
                </button>
              </div>
            </form>
          </div>
        ) : tab === 'register' ? (
          <form onSubmit={(e) => void handleSubmitRegister(e)} className="p-4 space-y-3">
            <div className="p-2.5 rounded bg-violet-500/10 border border-violet-500/30 text-[11px] text-violet-200 flex items-start gap-2">
              <Building2 className="w-4 h-4 text-violet-400 shrink-0 mt-0.5" />
              <span>
                自助开通独立多租户工作空间（自动授予组织 Owner / Admin 权限并初始化默认具身项目）
              </span>
            </div>

            <div className="space-y-2">
              <input
                type="text"
                required
                value={regOrg}
                onChange={(e) => setRegOrg(e.target.value)}
                placeholder="企业 / 实验室名称（如：星辰具身机器人实验室）"
                className="w-full rounded bg-surface-950 border border-surface-700 px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
              />
              <input
                type="text"
                required
                value={regUsername}
                onChange={(e) => setRegUsername(e.target.value)}
                placeholder="管理员姓名"
                className="w-full rounded bg-surface-950 border border-surface-700 px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
              />
              <input
                type="email"
                required
                value={regEmail}
                onChange={(e) => setRegEmail(e.target.value)}
                placeholder="工作邮箱（如 founder@company.ai）"
                className="w-full rounded bg-surface-950 border border-surface-700 px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
              />
              <input
                type="password"
                required
                minLength={8}
                value={regPassword}
                onChange={(e) => setRegPassword(e.target.value)}
                placeholder="设置密码（至少 8 位）"
                className="w-full rounded bg-surface-950 border border-surface-700 px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
              />
              <select
                value={regPlan}
                onChange={(e) => setRegPlan(e.target.value as PlanTier)}
                className="w-full rounded bg-surface-950 border border-surface-700 px-2.5 py-1.5 text-xs text-zinc-200"
              >
                <option value="free">初始方案：Free 个人探索版（¥0 / 月）</option>
                <option value="pro">初始方案：Pro 研发专业版（¥199 / 席位 / 月）</option>
                <option value="team">初始方案：Team 数采团队版（¥499 / 席位 / 月）</option>
              </select>
            </div>

            {authError && <div className="text-xs text-rose-400">{authError}</div>}

            <button
              type="submit"
              disabled={authLoading}
              className="w-full py-2 rounded bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-xs font-medium text-white"
            >
              {authLoading ? '正在开通工作空间...' : '免费开通企业工作台'}
            </button>
          </form>
        ) : (
          <form onSubmit={(e) => void handleSubmitInvite(e)} className="p-4 space-y-3">
            <div className="p-2.5 rounded bg-violet-500/10 border border-violet-500/30 text-[11px] text-violet-200">
              粘贴企业管理员发送的 <code className="font-mono">epi_inv_...</code> 邀请码，设置姓名与密码即可加入对应企业租户。
            </div>
            <div className="space-y-2">
              <input
                type="text"
                required
                value={invToken}
                onChange={(e) => setInvToken(e.target.value)}
                placeholder="邀请码 (epi_inv_...)"
                className="w-full rounded bg-surface-950 border border-surface-700 px-2.5 py-1.5 text-xs font-mono text-zinc-100"
              />
              <input
                type="text"
                required
                value={invName}
                onChange={(e) => setInvName(e.target.value)}
                placeholder="你的姓名"
                className="w-full rounded bg-surface-950 border border-surface-700 px-2.5 py-1.5 text-xs text-zinc-100"
              />
              <input
                type="password"
                required
                minLength={8}
                value={invPass}
                onChange={(e) => setInvPass(e.target.value)}
                placeholder="设置登录密码（至少 8 位）"
                className="w-full rounded bg-surface-950 border border-surface-700 px-2.5 py-1.5 text-xs text-zinc-100"
              />
            </div>
            {authError && <div className="text-xs text-rose-400">{authError}</div>}
            <button
              type="submit"
              disabled={authLoading}
              className="w-full py-2 rounded bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-xs font-medium text-white"
            >
              {authLoading ? '正在加入团队...' : '接受邀请并加入组织'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
