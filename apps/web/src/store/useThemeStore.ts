import { create } from 'zustand';

export type UiTheme = 'dark' | 'light';

const THEME_STORAGE_KEY = 'episcope_ui_theme_v1';

function applyDomTheme(theme: UiTheme): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.remove('dark', 'light');
  root.classList.add(theme);
}

function getInitialTheme(): UiTheme {
  if (typeof window === 'undefined') return 'dark';
  const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
  const initial: UiTheme = saved === 'light' ? 'light' : 'dark';
  applyDomTheme(initial);
  return initial;
}

interface ThemeStoreState {
  theme: UiTheme;
  setTheme: (theme: UiTheme) => void;
  toggleTheme: () => void;
}

export const useThemeStore = create<ThemeStoreState>((set, get) => ({
  theme: getInitialTheme(),

  setTheme: (theme) => {
    applyDomTheme(theme);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    }
    set({ theme });
  },

  toggleTheme: () => {
    const next: UiTheme = get().theme === 'dark' ? 'light' : 'dark';
    get().setTheme(next);
  },
}));
