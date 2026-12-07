import { create } from 'zustand';
import {
  apiClient,
  type ApiAuthQuota,
  type ApiUser,
  type PlanTier,
  type UserRole,
} from '@/services/apiClient';

const TOKEN_STORAGE_KEY = 'episcope_jwt_token';
const authSessionResetListeners = new Set<() => void>();

export function registerAuthSessionResetListener(fn: () => void): () => void {
  authSessionResetListeners.add(fn);
  return () => authSessionResetListeners.delete(fn);
}

export type DataSourceMode = 'api' | 'offline_mock';

export const DEMO_ACCOUNTS: Array<{
  role: UserRole;
  label: string;
  email: string;
  desc: string;
}> = [
  {
    role: 'admin',
    label: '系统管理员',
    email: 'admin@episcope.dev',
    desc: '全部权限 · 可撤回已通过工单',
  },
  {
    role: 'reviewer',
    label: '质检工程师',
    email: 'reviewer@episcope.dev',
    desc: '认领/通过/驳回 · 人工打标',
  },
  {
    role: 'algorithm',
    label: '算法研究员',
    email: 'algo@episcope.dev',
    desc: '数据入库/预检 · 质检状态只读',
  },
];

interface AuthStoreState {
  token: string | null;
  user: ApiUser | null;
  quota: ApiAuthQuota | null;
  mode: DataSourceMode;
  apiReachable: boolean;
  authLoading: boolean;
  authError: string | null;
  showLoginModal: boolean;

  bootstrapAuth: () => Promise<void>;
  refreshQuota: () => Promise<void>;
  loginWithCredentials: (email: string, password: string) => Promise<boolean>;
  registerOrganization: (input: {
    email: string;
    password: string;
    username: string;
    orgName: string;
    planTier?: PlanTier;
  }) => Promise<boolean>;
  acceptInviteToken: (input: {
    token: string;
    username: string;
    password: string;
  }) => Promise<boolean>;
  quickLoginRole: (role: UserRole) => Promise<boolean>;
  switchMode: (mode: DataSourceMode) => void;
  setShowLoginModal: (show: boolean) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthStoreState>((set, get) => ({
  token: typeof window !== 'undefined' ? localStorage.getItem(TOKEN_STORAGE_KEY) : null,
  user: null,
  quota: null,
  mode: 'offline_mock',
  apiReachable: false,
  authLoading: false,
  authError: null,
  showLoginModal: false,

  refreshQuota: async () => {
    const { token, mode } = get();
    if (!token || mode !== 'api') {
      set({ quota: null });
      return;
    }
    try {
      const q = await apiClient.getMyQuota(token);
      set({ quota: q });
    } catch {
      // keep previous quota on transient error
    }
  },

  bootstrapAuth: async () => {
    set({ authLoading: true, authError: null });
    try {
      await apiClient.checkHealth();
      set({ apiReachable: true });

      const existingToken = get().token;
      if (existingToken) {
        try {
          const me = await apiClient.getMe(existingToken);
          set({ user: me, mode: 'api', authLoading: false });
          void get().refreshQuota();
          return;
        } catch {
          localStorage.removeItem(TOKEN_STORAGE_KEY);
          set({ token: null, user: null, quota: null });
        }
      }

      // Auto-login as demo reviewer for frictionless local full-stack experience
      const ok = await get().quickLoginRole('reviewer');
      if (!ok) {
        set({ mode: 'offline_mock', authLoading: false });
      }
    } catch {
      // Backend unavailable -> gracefully stay in Offline SoA Mock mode
      set({ apiReachable: false, mode: 'offline_mock', authLoading: false });
    }
  },

  loginWithCredentials: async (email: string, password: string) => {
    set({ authLoading: true, authError: null });
    try {
      const resp = await apiClient.login(email, password);
      localStorage.setItem(TOKEN_STORAGE_KEY, resp.access_token);
      set({
        token: resp.access_token,
        user: resp.user,
        mode: 'api',
        apiReachable: true,
        authLoading: false,
        showLoginModal: false,
      });
      for (const fn of authSessionResetListeners) fn();
      void get().refreshQuota();
      return true;
    } catch (err) {
      set({
        authLoading: false,
        authError: err instanceof Error ? err.message : '登录失败',
      });
      return false;
    }
  },

  registerOrganization: async (input) => {
    set({ authLoading: true, authError: null });
    try {
      const resp = await apiClient.register({
        email: input.email,
        password: input.password,
        username: input.username,
        org_name: input.orgName,
        plan_tier: input.planTier ?? 'free',
      });
      localStorage.setItem(TOKEN_STORAGE_KEY, resp.access_token);
      set({
        token: resp.access_token,
        user: resp.user,
        mode: 'api',
        apiReachable: true,
        authLoading: false,
        showLoginModal: false,
      });
      for (const fn of authSessionResetListeners) fn();
      void get().refreshQuota();
      return true;
    } catch (err) {
      set({
        authLoading: false,
        authError: err instanceof Error ? err.message : '注册失败',
      });
      return false;
    }
  },

  acceptInviteToken: async (input) => {
    set({ authLoading: true, authError: null });
    try {
      const resp = await apiClient.acceptOrgInvite(input);
      localStorage.setItem(TOKEN_STORAGE_KEY, resp.access_token);
      set({
        token: resp.access_token,
        user: resp.user,
        mode: 'api',
        apiReachable: true,
        authLoading: false,
        showLoginModal: false,
      });
      for (const fn of authSessionResetListeners) fn();
      void get().refreshQuota();
      return true;
    } catch (err) {
      set({
        authLoading: false,
        authError: err instanceof Error ? err.message : '接受邀请失败',
      });
      return false;
    }
  },

  quickLoginRole: async (role: UserRole) => {
    const account = DEMO_ACCOUNTS.find((a) => a.role === role);
    if (!account) return false;
    return get().loginWithCredentials(account.email, 'EpiScope123!');
  },

  switchMode: (mode: DataSourceMode) => {
    set({ mode });
  },

  setShowLoginModal: (show: boolean) => set({ showLoginModal: show, authError: null }),

  logout: () => {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    set({ token: null, user: null, quota: null, mode: 'offline_mock' });
    for (const fn of authSessionResetListeners) fn();
  },
}));
