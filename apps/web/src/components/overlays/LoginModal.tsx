import { useState } from 'react';
import { Shield, X } from 'lucide-react';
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
  const switchMode = useAuthStore((s) => s.switchMode);
  const refreshCatalog = useEpisodeStore((s) => s.refreshCatalog);

  const [email, setEmail] = useState('reviewer@episcope.dev');
  const [password, setPassword] = useState('EpiScope123!');

  if (!show) return null;

  const handleQuickRole = async (role: 'admin' | 'reviewer' | 'algorithm') => {
    const ok = await quickLoginRole(role);
    if (ok) {
      await refreshCatalog();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await loginWithCredentials(email, password);
    if (ok) {
      await refreshCatalog();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-lg bg-surface-900 border border-surface-700 shadow-2xl overflow-hidden">
        <div className="px-4 py-3 bg-surface-850 border-b border-surface-700 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <Shield className="w-4 h-4 text-violet-400" />
            <span>RBAC 角色切换与后端连接</span>
          </div>
          <button
            type="button"
            onClick={() => setShow(false)}
            className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-surface-700"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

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
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-2.5 pt-2 border-t border-surface-700">
            <div className="text-[11px] font-medium text-zinc-400">手动账号登录</div>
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
      </div>
    </div>
  );
}
