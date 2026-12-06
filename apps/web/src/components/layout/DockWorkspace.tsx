import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  createDockview,
  themeAbyss,
  type DockviewApi,
  type IContentRenderer,
} from 'dockview';
import 'dockview/dist/styles/dockview.css';
import { EpisodeExplorerPanel } from '@/components/panels/EpisodeExplorerPanel';
import { JointCurvePanel } from '@/components/panels/JointCurvePanel';
import { QAReviewPanel } from '@/components/panels/QAReviewPanel';
import { VideoGridPanel } from '@/components/panels/VideoGridPanel';
import { Viewport3DPanel } from '@/components/panels/Viewport3DPanel';

interface PortalPanelRecord {
  id: string;
  componentName: string;
  container: HTMLDivElement;
}

const PANEL_RENDERERS: Record<string, () => ReactNode> = {
  explorer: () => <EpisodeExplorerPanel />,
  viewport3d: () => <Viewport3DPanel />,
  videos: () => <VideoGridPanel />,
  curves: () => <JointCurvePanel />,
  qa: () => <QAReviewPanel />,
};

/**
 * React 19 Portal host around Dockview v8 core (`createDockview`).
 * Provides full IDE-style split, tabbing, resizing, and drag-and-drop panels
 * while preserving React context and avoiding extra React wrapper peer conflicts.
 */
export function DockWorkspace() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<DockviewApi | null>(null);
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
              { id: options.id, componentName: options.name, container },
            ]);
          },
          dispose: () => {
            setPortals((prev) => prev.filter((p) => p.id !== options.id));
          },
        };
      },
    });
    apiRef.current = api;

    // Build default Embodied AI multi-modal IDE layout:
    // Left (22%): Episode Explorer & Precheck
    // Center-Top: 3D Robot Viewport | Right-Top: Multi-View Cameras
    // Center+Right Bottom (34%): Joint Telemetry Curves (state vs action)
    const explorerPanel = api.addPanel({
      id: 'panel-explorer',
      component: 'explorer',
      title: '数据集与预检',
    });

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

    videosPanel.api.setActive();

    const curvesPanel = api.addPanel({
      id: 'panel-curves',
      component: 'curves',
      title: '关节状态与指令曲线（state vs action）',
      position: { referencePanel: viewportPanel, direction: 'below' },
    });

    // Proportional initial sizing once layout settles
    requestAnimationFrame(() => {
      const totalW = host.clientWidth;
      const totalH = host.clientHeight;
      if (totalW > 600) {
        explorerPanel.group.api.setSize({ width: Math.round(totalW * 0.22) });
      }
      if (totalH > 400) {
        curvesPanel.group.api.setSize({ height: Math.round(totalH * 0.36) });
      }
    });

    return () => {
      api.dispose();
      apiRef.current = null;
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
