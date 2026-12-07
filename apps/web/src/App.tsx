import { lazy, Suspense, useEffect, useState } from 'react';
import { Upload } from 'lucide-react';
import { DockWorkspace } from '@/components/layout/DockWorkspace';
import { TopHeader } from '@/components/layout/TopHeader';
import { LoginModal } from '@/components/overlays/LoginModal';
import { PerfHud } from '@/components/overlays/PerfHud';
import { TimelineBar } from '@/components/timeline/TimelineBar';
import { masterClock } from '@/core/MasterClock';
import { setApiLatencyListener } from '@/services/apiClient';
import { registerAuthSessionResetListener, useAuthStore } from '@/store/useAuthStore';
import { useCopilotStore } from '@/store/useCopilotStore';
import { useEpisodeStore } from '@/store/useEpisodeStore';
import { usePerfStore } from '@/store/usePerfStore';
import { useStudioStore } from '@/store/useStudioStore';
import { useThemeStore } from '@/store/useThemeStore';

const ProductLandingView = lazy(() =>
  import('@/components/landing/ProductLandingView').then((m) => ({ default: m.ProductLandingView })),
);
const DatasetVersionsModal = lazy(() =>
  import('@/components/overlays/DatasetVersionsModal').then((m) => ({
    default: m.DatasetVersionsModal,
  })),
);
const EnterpriseConsoleModal = lazy(() =>
  import('@/components/overlays/EnterpriseConsoleModal').then((m) => ({
    default: m.EnterpriseConsoleModal,
  })),
);
const ObservabilityModal = lazy(() =>
  import('@/components/overlays/ObservabilityModal').then((m) => ({
    default: m.ObservabilityModal,
  })),
);
const OpenSourceModal = lazy(() =>
  import('@/components/overlays/OpenSourceModal').then((m) => ({ default: m.OpenSourceModal })),
);
const UploadIngestModal = lazy(() =>
  import('@/components/overlays/UploadIngestModal').then((m) => ({
    default: m.UploadIngestModal,
  })),
);
const VisualSearchModal = lazy(() =>
  import('@/components/overlays/VisualSearchModal').then((m) => ({
    default: m.VisualSearchModal,
  })),
);
const QaAnalyticsModal = lazy(() =>
  import('@/components/overlays/QaAnalyticsModal').then((m) => ({
    default: m.QaAnalyticsModal,
  })),
);

export function App() {
  const bootstrapAuth = useAuthStore((s) => s.bootstrapAuth);
  const setShowLoginModal = useAuthStore((s) => s.setShowLoginModal);
  const refreshCatalog = useEpisodeStore((s) => s.refreshCatalog);
  const bufferVersion = useEpisodeStore((s) => s.bufferVersion);
  const activeMeta = useEpisodeStore((s) => s.activeMeta);
  const recordApiLatency = usePerfStore((s) => s.recordApiLatency);

  const isDragOver = useStudioStore((s) => s.isDragOver);
  const setIsDragOver = useStudioStore((s) => s.setIsDragOver);
  const openLocalFiles = useStudioStore((s) => s.openLocalFiles);
  const syncFromActiveBuffer = useStudioStore((s) => s.syncFromActiveBuffer);
  const showOpenSourceModal = useStudioStore((s) => s.showOpenSourceModal);
  const setShowOpenSourceModal = useStudioStore((s) => s.setShowOpenSourceModal);
  const showObservabilityModal = useCopilotStore((s) => s.showObservabilityModal);
  useThemeStore((s) => s.theme);

  const [showLanding, setShowLanding] = useState(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('view') === 'landing';
  });
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [showDatasetsModal, setShowDatasetsModal] = useState(false);
  const [showEnterpriseModal, setShowEnterpriseModal] = useState(false);
  const [showVisualSearchModal, setShowVisualSearchModal] = useState(false);
  const [showQaAnalyticsModal, setShowQaAnalyticsModal] = useState(false);

  useEffect(() => {
    setApiLatencyListener(recordApiLatency);
    return () => setApiLatencyListener(null);
  }, [recordApiLatency]);

  useEffect(() => {
    void bootstrapAuth().then(() => refreshCatalog());
    return registerAuthSessionResetListener(() => {
      void refreshCatalog();
    });
  }, [bootstrapAuth, refreshCatalog]);

  // Keep Foxglove TopicTree & Diagnostics panels synchronized whenever an episode loads
  useEffect(() => {
    if (!activeMeta) return;
    if (
      activeMeta.datasetName === 'local/mcap-file' ||
      activeMeta.datasetName === 'local/parquet-file'
    ) {
      return;
    }
    const origin = activeMeta.sourceMode === 'api' ? 'cloud_api' : 'offline_mock';
    const label =
      activeMeta.sourceMode === 'api'
        ? `云端 API · ${activeMeta.episodeCode}`
        : `离线 SoA · ${activeMeta.episodeCode}`;
    syncFromActiveBuffer(origin, label);
  }, [bufferVersion, activeMeta, syncFromActiveBuffer]);

  // Global QA keyboard shortcuts (Space, ArrowLeft/Right, [/], Escape)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        masterClock.togglePlay();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        masterClock.stepFrame(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        masterClock.stepFrame(1);
      } else if (e.key === '[') {
        e.preventDefault();
        masterClock.jumpToAnomaly(-1);
      } else if (e.key === ']') {
        e.preventDefault();
        masterClock.jumpToAnomaly(1);
      } else if (e.key === 'Escape') {
        masterClock.clearHighlight();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (showLanding) {
    return (
      <>
        <Suspense fallback={<div className="h-screen w-screen bg-[#07080c]" />}>
          <ProductLandingView
            onEnterStudio={() => setShowLanding(false)}
            onOpenSignup={() => {
              setShowLanding(false);
              setShowLoginModal(true);
            }}
            onOpenEnterpriseBilling={() => {
              setShowLanding(false);
              setShowEnterpriseModal(true);
            }}
            onOpenLocalSource={() => {
              setShowLanding(false);
              setShowOpenSourceModal(true);
            }}
          />
        </Suspense>
        <LoginModal />
      </>
    );
  }

  return (
    <div
      className="h-screen w-screen flex flex-col bg-surface-950 text-zinc-100 overflow-hidden relative"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          if (!isDragOver) setIsDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) {
          setIsDragOver(false);
        }
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files.length > 0) {
          e.preventDefault();
          setIsDragOver(false);
          void openLocalFiles(e.dataTransfer.files);
        }
      }}
    >
      <TopHeader
        onOpenUploadModal={() => setShowUploadModal(true)}
        onOpenDatasetsModal={() => setShowDatasetsModal(true)}
        onOpenEnterpriseModal={() => setShowEnterpriseModal(true)}
        onOpenVisualSearchModal={() => setShowVisualSearchModal(true)}
        onOpenQaAnalyticsModal={() => setShowQaAnalyticsModal(true)}
        onOpenLanding={() => setShowLanding(true)}
      />
      <DockWorkspace />
      <TimelineBar />
      <PerfHud />
      <LoginModal />
      <Suspense fallback={null}>
        {showOpenSourceModal && <OpenSourceModal />}
        {showUploadModal && (
          <UploadIngestModal open={showUploadModal} onClose={() => setShowUploadModal(false)} />
        )}
        {showDatasetsModal && (
          <DatasetVersionsModal
            open={showDatasetsModal}
            onClose={() => setShowDatasetsModal(false)}
          />
        )}
        {showEnterpriseModal && (
          <EnterpriseConsoleModal
            open={showEnterpriseModal}
            onClose={() => setShowEnterpriseModal(false)}
          />
        )}
        {showVisualSearchModal && (
          <VisualSearchModal
            open={showVisualSearchModal}
            onClose={() => setShowVisualSearchModal(false)}
          />
        )}
        {showQaAnalyticsModal && (
          <QaAnalyticsModal
            open={showQaAnalyticsModal}
            onClose={() => setShowQaAnalyticsModal(false)}
          />
        )}
        {showObservabilityModal && <ObservabilityModal />}
      </Suspense>

      {/* Global Foxglove-style Drag & Drop Overlay */}
      {isDragOver && (
        <div className="fixed inset-0 z-[250] bg-surface-950/85 backdrop-blur-sm flex items-center justify-center pointer-events-none">
          <div className="px-10 py-8 rounded-xl border-2 border-dashed border-violet-500 bg-surface-900/90 text-center shadow-2xl">
            <Upload className="w-10 h-10 text-violet-400 mx-auto mb-3" />
            <div className="text-base font-semibold text-zinc-100">
              松手立即在浏览器端零上传解析
            </div>
            <div className="text-xs font-mono text-zinc-400 mt-1.5">
              支持 .mcap (ROS 2 / Foxglove) · .parquet (LeRobot v2) · .urdf + .stl · .mp4
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
