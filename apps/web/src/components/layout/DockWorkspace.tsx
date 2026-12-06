import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  createDockview,
  themeAbyss,
  type DockviewApi,
  type IContentRenderer,
  type SerializedDockview,
} from 'dockview';
import 'dockview/dist/styles/dockview.css';
import { CopilotPanel } from '@/components/panels/CopilotPanel';
import { DiagnosticsPanel } from '@/components/panels/DiagnosticsPanel';
import { EpisodeExplorerPanel } from '@/components/panels/EpisodeExplorerPanel';
import { JointCurvePanel } from '@/components/panels/JointCurvePanel';
import { QAReviewPanel } from '@/components/panels/QAReviewPanel';
import { RawMessagesPanel } from '@/components/panels/RawMessagesPanel';
import { TopicTreePanel } from '@/components/panels/TopicTreePanel';
import { VideoGridPanel } from '@/components/panels/VideoGridPanel';
import { Viewport3DPanel } from '@/components/panels/Viewport3DPanel';

export type PanelComponentType =
  | 'explorer'
  | 'viewport3d'
  | 'videos'
  | 'curves'
  | 'qa'
  | 'copilot'
  | 'topics'
  | 'raw'
  | 'diagnostics';

export interface PanelCatalogEntry {
  type: PanelComponentType;
  title: string;
  desc: string;
}

export const PANEL_CATALOG: PanelCatalogEntry[] = [
  { type: 'viewport3d', title: '3D 运动学视口', desc: 'URDF / 点云 PointCloud2 / TF 树' },
  { type: 'curves', title: '关节与表达式曲线', desc: 'state vs action + 自定义公式' },
  { type: 'videos', title: '多视角相机', desc: 'HTTP 206 Range 帧级同步视频' },
  { type: 'topics', title: 'Topic 数据流树', desc: '查看通道、频率、Schema 与字段' },
  { type: 'raw', title: 'Raw Messages 原始帧', desc: '逐帧结构化 JSON 与误差 Diff' },
  { type: 'diagnostics', title: '日志与诊断', desc: '预检告警、/rosout 与实时事件' },
  { type: 'explorer', title: '数据集与预检', desc: '多维检索、预检摘要与异常列表' },
  { type: 'qa', title: '质检复核与审计', desc: 'RBAC 状态流转、人工打标与审计' },
  { type: 'copilot', title: 'EpiCopilot 助手', desc: '自然语言查库、分析与 3D 联动' },
];

export type LayoutPresetId = 'qa_default' | 'algo_debug' | 'telemetry_overview';

export interface SavedLayoutRecord {
  id: string;
  name: string;
  savedAt: string;
  layout: SerializedDockview;
}

const ACTIVE_LAYOUT_KEY = 'episcope_studio_active_layout_v2';
const SAVED_LAYOUTS_KEY = 'episcope_studio_saved_layouts_v2';

const PANEL_RENDERERS: Record<PanelComponentType, () => ReactNode> = {
  explorer: () => <EpisodeExplorerPanel />,
  viewport3d: () => <Viewport3DPanel />,
  videos: () => <VideoGridPanel />,
  curves: () => <JointCurvePanel />,
  qa: () => <QAReviewPanel />,
  copilot: () => <CopilotPanel />,
  topics: () => <TopicTreePanel />,
  raw: () => <RawMessagesPanel />,
  diagnostics: () => <DiagnosticsPanel />,
};

interface PortalPanelRecord {
  id: string;
  componentName: PanelComponentType;
  container: HTMLDivElement;
}

function applyPresetToApi(api: DockviewApi, host: HTMLElement, preset: LayoutPresetId): void {
  api.clear();
  const totalW = host.clientWidth;
  const totalH = host.clientHeight;

  if (preset === 'algo_debug') {
    const topicsPanel = api.addPanel({
      id: 'panel-topics',
      component: 'topics',
      title: 'Topic 数据流树',
    });
    api.addPanel({
      id: 'panel-explorer',
      component: 'explorer',
      title: '数据集与预检',
      position: { referencePanel: topicsPanel, direction: 'within' },
    });
    topicsPanel.api.setActive();

    const viewportPanel = api.addPanel({
      id: 'panel-viewport3d',
      component: 'viewport3d',
      title: '3D 运动学视口',
      position: { referencePanel: topicsPanel, direction: 'right' },
    });

    const rawPanel = api.addPanel({
      id: 'panel-raw',
      component: 'raw',
      title: 'Raw Messages 原始帧',
      position: { referencePanel: viewportPanel, direction: 'right' },
    });
    api.addPanel({
      id: 'panel-copilot',
      component: 'copilot',
      title: 'EpiCopilot 助手',
      position: { referencePanel: rawPanel, direction: 'within' },
    });
    rawPanel.api.setActive();

    const curvesPanel = api.addPanel({
      id: 'panel-curves',
      component: 'curves',
      title: '关节与表达式曲线',
      position: { referencePanel: viewportPanel, direction: 'below' },
    });
    api.addPanel({
      id: 'panel-diagnostics',
      component: 'diagnostics',
      title: '日志与诊断',
      position: { referencePanel: curvesPanel, direction: 'within' },
    });
    curvesPanel.api.setActive();

    requestAnimationFrame(() => {
      if (totalW > 600) topicsPanel.group.api.setSize({ width: Math.round(totalW * 0.22) });
      if (totalH > 400) curvesPanel.group.api.setSize({ height: Math.round(totalH * 0.38) });
    });
    return;
  }

  if (preset === 'telemetry_overview') {
    const topicsPanel = api.addPanel({
      id: 'panel-topics',
      component: 'topics',
      title: 'Topic 数据流树',
    });
    const viewportPanel = api.addPanel({
      id: 'panel-viewport3d',
      component: 'viewport3d',
      title: '3D 运动学视口',
      position: { referencePanel: topicsPanel, direction: 'right' },
    });
    api.addPanel({
      id: 'panel-videos',
      component: 'videos',
      title: '多视角相机',
      position: { referencePanel: viewportPanel, direction: 'right' },
    });
    const curvesPanel = api.addPanel({
      id: 'panel-curves',
      component: 'curves',
      title: '关节与表达式曲线',
      position: { referencePanel: viewportPanel, direction: 'below' },
    });
    api.addPanel({
      id: 'panel-raw',
      component: 'raw',
      title: 'Raw Messages 原始帧',
      position: { referencePanel: curvesPanel, direction: 'right' },
    });
    api.addPanel({
      id: 'panel-diagnostics',
      component: 'diagnostics',
      title: '日志与诊断',
      position: { referencePanel: topicsPanel, direction: 'below' },
    });

    requestAnimationFrame(() => {
      if (totalW > 600) topicsPanel.group.api.setSize({ width: Math.round(totalW * 0.23) });
      if (totalH > 400) curvesPanel.group.api.setSize({ height: Math.round(totalH * 0.38) });
    });
    return;
  }

  // Default: qa_default (Embodied QA Studio)
  const explorerPanel = api.addPanel({
    id: 'panel-explorer',
    component: 'explorer',
    title: '数据集与预检',
  });
  api.addPanel({
    id: 'panel-topics',
    component: 'topics',
    title: 'Topic 数据流树',
    position: { referencePanel: explorerPanel, direction: 'within' },
  });
  explorerPanel.api.setActive();

  const viewportPanel = api.addPanel({
    id: 'panel-viewport3d',
    component: 'viewport3d',
    title: '3D 运动学视口',
    position: { referencePanel: explorerPanel, direction: 'right' },
  });

  const videosPanel = api.addPanel({
    id: 'panel-videos',
    component: 'videos',
    title: '多视角相机',
    position: { referencePanel: viewportPanel, direction: 'right' },
  });
  api.addPanel({
    id: 'panel-qa',
    component: 'qa',
    title: '质检复核与审计',
    position: { referencePanel: videosPanel, direction: 'within' },
  });
  api.addPanel({
    id: 'panel-copilot',
    component: 'copilot',
    title: 'EpiCopilot 助手',
    position: { referencePanel: videosPanel, direction: 'within' },
  });
  api.addPanel({
    id: 'panel-raw',
    component: 'raw',
    title: 'Raw Messages',
    position: { referencePanel: videosPanel, direction: 'within' },
  });
  videosPanel.api.setActive();

  const curvesPanel = api.addPanel({
    id: 'panel-curves',
    component: 'curves',
    title: '关节与表达式曲线',
    position: { referencePanel: viewportPanel, direction: 'below' },
  });
  api.addPanel({
    id: 'panel-diagnostics',
    component: 'diagnostics',
    title: '日志与诊断',
    position: { referencePanel: curvesPanel, direction: 'within' },
  });
  curvesPanel.api.setActive();

  requestAnimationFrame(() => {
    if (totalW > 600) {
      explorerPanel.group.api.setSize({ width: Math.round(totalW * 0.22) });
    }
    if (totalH > 400) {
      curvesPanel.group.api.setSize({ height: Math.round(totalH * 0.36) });
    }
  });
}

// Imperative workspace controller bridge used by TopHeader ("+ 添加面板" & "布局管理")
class WorkspaceController {
  private api: DockviewApi | null = null;
  private host: HTMLElement | null = null;
  private panelSeq = 1;

  public attach(api: DockviewApi, host: HTMLElement): void {
    this.api = api;
    this.host = host;
  }

  public detach(): void {
    this.api = null;
    this.host = null;
  }

  public addPanel(type: PanelComponentType): void {
    if (!this.api) return;
    const meta = PANEL_CATALOG.find((c) => c.type === type);
    const id = `panel-${type}-${Date.now()}-${this.panelSeq++}`;
    this.api.addPanel({
      id,
      component: type,
      title: meta?.title ?? type,
    });
  }

  public applyPreset(preset: LayoutPresetId): void {
    if (!this.api || !this.host) return;
    applyPresetToApi(this.api, this.host, preset);
    this.persistActive();
  }

  public persistActive(): void {
    if (!this.api) return;
    try {
      localStorage.setItem(ACTIVE_LAYOUT_KEY, JSON.stringify(this.api.toJSON()));
    } catch {
      // ignore storage quota errors
    }
  }

  public listSavedLayouts(): SavedLayoutRecord[] {
    try {
      const raw = localStorage.getItem(SAVED_LAYOUTS_KEY);
      if (!raw) return [];
      return JSON.parse(raw) as SavedLayoutRecord[];
    } catch {
      return [];
    }
  }

  public saveNamedLayout(name: string): SavedLayoutRecord[] {
    if (!this.api) return this.listSavedLayouts();
    const record: SavedLayoutRecord = {
      id: `layout-${Date.now()}`,
      name: name.trim() || `自定义布局 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`,
      savedAt: new Date().toISOString(),
      layout: this.api.toJSON(),
    };
    const next = [record, ...this.listSavedLayouts()].slice(0, 12);
    localStorage.setItem(SAVED_LAYOUTS_KEY, JSON.stringify(next));
    return next;
  }

  public loadSavedLayout(id: string): void {
    if (!this.api) return;
    const target = this.listSavedLayouts().find((r) => r.id === id);
    if (!target) return;
    this.api.fromJSON(target.layout);
    this.persistActive();
  }

  public deleteSavedLayout(id: string): SavedLayoutRecord[] {
    const next = this.listSavedLayouts().filter((r) => r.id !== id);
    localStorage.setItem(SAVED_LAYOUTS_KEY, JSON.stringify(next));
    return next;
  }

  public exportLayoutJson(): string {
    if (!this.api) return '{}';
    return JSON.stringify(this.api.toJSON(), null, 2);
  }

  public importLayoutJson(raw: string): boolean {
    if (!this.api) return false;
    try {
      const parsed = JSON.parse(raw) as SerializedDockview;
      this.api.fromJSON(parsed);
      this.persistActive();
      return true;
    } catch {
      return false;
    }
  }
}

export const workspaceController = new WorkspaceController();

export function DockWorkspace() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [portals, setPortals] = useState<PortalPanelRecord[]>([]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const api = createDockview(host, {
      theme: themeAbyss,
      createComponent: (options): IContentRenderer => {
        const container = document.createElement('div');
        container.style.width = '100%';
        container.style.height = '100%';
        container.style.overflow = 'hidden';

        return {
          element: container,
          init: () => {
            setPortals((prev) => [
              ...prev.filter((p) => p.id !== options.id),
              {
                id: options.id,
                componentName: options.name as PanelComponentType,
                container,
              },
            ]);
          },
          dispose: () => {
            setPortals((prev) => prev.filter((p) => p.id !== options.id));
          },
        };
      },
    });

    workspaceController.attach(api, host);

    // Restore persisted layout if valid, otherwise load qa_default preset
    let restored = false;
    try {
      const savedRaw = localStorage.getItem(ACTIVE_LAYOUT_KEY);
      if (savedRaw) {
        const parsed = JSON.parse(savedRaw) as SerializedDockview;
        api.fromJSON(parsed);
        restored = api.panels.length > 0;
      }
    } catch {
      restored = false;
    }

    if (!restored) {
      applyPresetToApi(api, host, 'qa_default');
    }

    const layoutDisp = api.onDidLayoutChange(() => {
      workspaceController.persistActive();
    });

    return () => {
      layoutDisp.dispose();
      workspaceController.detach();
      api.dispose();
      setPortals([]);
    };
  }, []);

  return (
    <div className="flex-1 min-h-0 w-full relative">
      <div ref={hostRef} className="h-full w-full" />
      {portals.map((p) => {
        const render = PANEL_RENDERERS[p.componentName];
        if (!render) return null;
        return createPortal(render(), p.container, p.id);
      })}
    </div>
  );
}
