import { useEffect } from 'react';
import { DockWorkspace } from '@/components/layout/DockWorkspace';
import { TopHeader } from '@/components/layout/TopHeader';
import { LoginModal } from '@/components/overlays/LoginModal';
import { TimelineBar } from '@/components/timeline/TimelineBar';
import { masterClock } from '@/core/MasterClock';
import { useAuthStore } from '@/store/useAuthStore';
import { useEpisodeStore } from '@/store/useEpisodeStore';

export function App() {
  const bootstrapAuth = useAuthStore((s) => s.bootstrapAuth);
  const refreshCatalog = useEpisodeStore((s) => s.refreshCatalog);

  // Detect backend health -> auto-connect API (or gracefully fall back to Offline SoA Mock)
  useEffect(() => {
    void bootstrapAuth().then(() => refreshCatalog());
  }, [bootstrapAuth, refreshCatalog]);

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

  return (
    <div className="h-screen w-screen flex flex-col bg-surface-950 text-zinc-100 overflow-hidden">
      <TopHeader />
      <DockWorkspace />
      <TimelineBar />
      <LoginModal />
    </div>
  );
}

export default App;
