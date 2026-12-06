import type { DockviewApi, SerializedDockview } from 'dockview';

export type PanelType =
  | 'explorer'
  | 'topics'
  | 'viewport3d'
  | 'videos'
  | 'curves'
  | 'raw'
  | 'diagnostics'
  | 'qa'
  | 'copilot';

export interface PanelRegistryEntry {
  type: PanelType;
  title: string;
  description: string;
}

export const PANEL_REGISTRY: PanelRegistryEntry[] = [
  { type: 'viewport3d', title: '3D 运动学视口', description: 'URDF / 点云 / TF 树 / 末端轨迹' },
  { type: 'curves', title: '关节与表达式曲线', description: 'state vs action / 自定义 ƒ(x) 公式' },
  { type: 'videos', title: '多视角相机', description: 'HTTP 206 Range 帧级同步画面' },
  { type: 'topics', title: 'Topic 数据流树', description: '通道 Schema / Hz / 字段快速绘图' },
  { type: 'raw', title: 'Raw 原始帧检查器', description: '实时逐帧结构化 JSON 检查与复制' },
  { type: 'diagnostics', title: '诊断与节点日志', description: '预检/ROS 节点日志检索与定位' },
  { type: 'explorer', title: '数据集与预检', description: '多维检索、预检摘要与训练清单导出' },
  { type: 'qa', title: '质检复核与审计', description: 'RBAC 状态机流转、打标与审计链' },
  { type: 'copilot', title: 'EpiCopilot 助手', description: '自然语言质检排查与 3D 视口联动' },
];

export type LayoutPresetId = 'qa_default' | 'algo_debug' | 'live_monitor';

export interface SavedLayoutRecord {
  id: string;
  name: string;
  updatedAt: string;
  data: SerializedDockview;
}

const LAST_LAYOUT_KEY = 'episcope_last_layout_v2';
const CUSTOM_LAYOUTS_KEY = 'episcope_saved_layouts_v2';

export class LayoutController {
  private api: DockviewApi | null = null;
  private hostEl: HTMLElement | null = null;
  private panelCounter = 0;
  private saveTimer: number | null = null;

  public attach(api: DockviewApi, hostEl: HTMLElement): () => void {
    this.api = api;
    this.hostEl = hostEl;

    const restored = this.tryRestoreLastLayout();
    if (!restored) {
      this.applyPreset('qa_default');
    }

    const disposable = api.onDidLayoutChange(() => {
      if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
      this.saveTimer = window.setTimeout(() => {
        this.persistLastLayout();
      }, 400);
    });

    return () => {
      if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
      disposable.dispose();
      this.api = null;
      this.hostEl = null;
    };
  }

  public addPanel(type: PanelType): void {
    if (!this.api) return;
    const def = PANEL_REGISTRY.find((p) => p.type === type);
    if (!def) return;

    this.panelCounter += 1;
    const id = `panel-${type}-${Date.now()}-${this.panelCounter}`;
    const activePanel = this.api.activePanel;
    this.api.addPanel({
      id,
      component: type,
      title: def.title,
      position: activePanel ? { referencePanel: activePanel, direction: 'within' } : undefined,
    });
  }

  public applyPreset(preset: LayoutPresetId): void {
    if (!this.api) return;
    this.api.clear();

    if (preset === 'algo_debug') {
      const topics = this.api.addPanel({
        id: 'panel-topics',
        component: 'topics',
        title: 'Topic 数据流树',
      });
      this.api.addPanel({
        id: 'panel-explorer',
        component: 'explorer',
        title: '数据集与预检',
        position: { referencePanel: topics, direction: 'within' },
      });
      topics.api.setActive();

      const viewport = this.api.addPanel({
        id: 'panel-viewport3d',
        component: 'viewport3d',
        title: '3D 运动学视口',
        position: { referencePanel: topics, direction: 'right' },
      });

      const raw = this.api.addPanel({
        id: 'panel-raw',
        component: 'raw',
        title: 'Raw 原始帧检查器',
        position: { referencePanel: viewport, direction: 'right' },
      });
      this.api.addPanel({
        id: 'panel-diagnostics',
        component: 'diagnostics',
        title: '诊断与节点日志',
        position: { referencePanel: raw, direction: 'below' },
      });

      const curves = this.api.addPanel({
        id: 'panel-curves',
        component: 'curves',
        title: '关节与表达式曲线',
        position: { referencePanel: viewport, direction: 'below' },
      });

      this.scheduleSizing(topics.group.api, curves.group.api, 0.22, 0.42);
      return;
    }

    if (preset === 'live_monitor') {
      const viewport = this.api.addPanel({
        id: 'panel-viewport3d',
        component: 'viewport3d',
        title: '3D 运动学视口',
      });
      const videos = this.api.addPanel({
        id: 'panel-videos',
        component: 'videos',
        title: '多视角相机',
        position: { referencePanel: viewport, direction: 'right' },
      });
      const diag = this.api.addPanel({
        id: 'panel-diagnostics',
        component: 'diagnostics',
        title: '诊断与节点日志',
        position: { referencePanel: videos, direction: 'below' },
      });
      const curves = this.api.addPanel({
        id: 'panel-curves',
        component: 'curves',
        title: '关节与表达式曲线',
        position: { referencePanel: viewport, direction: 'below' },
      });
      this.api.addPanel({
        id: 'panel-topics',
        component: 'topics',
        title: 'Topic 数据流树',
        position: { referencePanel: diag, direction: 'within' },
      });
      this.scheduleSizing(undefined, curves.group.api, 0, 0.36);
      return;
    }

    // Default: qa_default (Full Embodied AI QA Studio)
    const explorer = this.api.addPanel({
      id: 'panel-explorer',
      component: 'explorer',
      title: '数据集与预检',
    });
    this.api.addPanel({
      id: 'panel-topics',
      component: 'topics',
      title: 'Topic 数据流树',
      position: { referencePanel: explorer, direction: 'within' },
    });
    explorer.api.setActive();

    const viewport = this.api.addPanel({
      id: 'panel-viewport3d',
      component: 'viewport3d',
      title: '3D 运动学视口',
      position: { referencePanel: explorer, direction: 'right' },
    });

    const videos = this.api.addPanel({
      id: 'panel-videos',
      component: 'videos',
      title: '多视角相机',
      position: { referencePanel: viewport, direction: 'right' },
    });
    this.api.addPanel({
      id: 'panel-qa',
      component: 'qa',
      title: '质检复核与审计',
      position: { referencePanel: videos, direction: 'within' },
    });
    this.api.addPanel({
      id: 'panel-copilot',
      component: 'copilot',
      title: 'EpiCopilot 助手',
      position: { referencePanel: videos, direction: 'within' },
    });
    this.api.addPanel({
      id: 'panel-raw',
      component: 'raw',
      title: 'Raw 原始帧',
      position: { referencePanel: videos, direction: 'within' },
    });
    videos.api.setActive();

    const curves = this.api.addPanel({
      id: 'panel-curves',
      component: 'curves',
      title: '关节与表达式曲线',
      position: { referencePanel: viewport, direction: 'below' },
    });
    this.api.addPanel({
      id: 'panel-diagnostics',
      component: 'diagnostics',
      title: '诊断日志',
      position: { referencePanel: curves, direction: 'within' },
    });
    curves.api.setActive();

    this.scheduleSizing(explorer.group.api, curves.group.api, 0.22, 0.38);
  }

  private scheduleSizing(
    leftGroupApi: { setSize: (s: { width: number }) => void } | undefined,
    bottomGroupApi: { setSize: (s: { height: number }) => void } | undefined,
    leftRatio: number,
    bottomRatio: number,
  ): void {
    requestAnimationFrame(() => {
      if (!this.hostEl) return;
      const w = this.hostEl.clientWidth;
      const h = this.hostEl.clientHeight;
      if (leftGroupApi && w > 600 && leftRatio > 0) {
        leftGroupApi.setSize({ width: Math.round(w * leftRatio) });
      }
      if (bottomGroupApi && h > 400 && bottomRatio > 0) {
        bottomGroupApi.setSize({ height: Math.round(h * bottomRatio) });
      }
    });
  }

  public getSavedLayouts(): SavedLayoutRecord[] {
    try {
      const raw = localStorage.getItem(CUSTOM_LAYOUTS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as SavedLayoutRecord[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  public saveCurrentLayout(name: string): SavedLayoutRecord | null {
    if (!this.api) return null;
    const trimmed = name.trim();
    if (!trimmed) return null;
    const record: SavedLayoutRecord = {
      id: `layout-${Date.now()}`,
      name: trimmed,
      updatedAt: new Date().toISOString(),
      data: this.api.toJSON(),
    };
    const next = [record, ...this.getSavedLayouts().filter((l) => l.name !== trimmed)].slice(0, 12);
    localStorage.setItem(CUSTOM_LAYOUTS_KEY, JSON.stringify(next));
    return record;
  }

  public loadSavedLayout(id: string): boolean {
    if (!this.api) return false;
    const found = this.getSavedLayouts().find((l) => l.id === id);
    if (!found) return false;
    try {
      this.api.fromJSON(found.data);
      return true;
    } catch {
      return false;
    }
  }

  public deleteSavedLayout(id: string): void {
    const next = this.getSavedLayouts().filter((l) => l.id !== id);
    localStorage.setItem(CUSTOM_LAYOUTS_KEY, JSON.stringify(next));
  }

  public exportLayoutJson(): string {
    if (!this.api) return '{}';
    return JSON.stringify(this.api.toJSON(), null, 2);
  }

  public importLayoutJson(rawJson: string): boolean {
    if (!this.api) return false;
    try {
      const parsed = JSON.parse(rawJson) as SerializedDockview;
      this.api.fromJSON(parsed);
      this.persistLastLayout();
      return true;
    } catch {
      return false;
    }
  }

  private persistLastLayout(): void {
    if (!this.api) return;
    try {
      localStorage.setItem(LAST_LAYOUT_KEY, JSON.stringify(this.api.toJSON()));
    } catch {
      // ignore storage quota errors
    }
  }

  private tryRestoreLastLayout(): boolean {
    if (!this.api) return false;
    try {
      const raw = localStorage.getItem(LAST_LAYOUT_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw) as SerializedDockview;
      if (!parsed || typeof parsed !== 'object' || !parsed.panels) return false;
      this.api.fromJSON(parsed);
      return Object.keys(parsed.panels).length > 0;
    } catch {
      localStorage.removeItem(LAST_LAYOUT_KEY);
      return false;
    }
  }
}

export const layoutController = new LayoutController();
