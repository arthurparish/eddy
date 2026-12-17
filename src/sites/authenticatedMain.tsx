import { Component, lazy, StrictMode, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { SitesWorkspace } from './SitesWorkspace';
const DetachedPreview = lazy(async () => ({ default: (await import('../editor/DetachedPreview')).DetachedPreview }));
const Comparisons = lazy(async () => ({ default: (await import('./Comparisons')).Comparisons }));

const detached = new URLSearchParams(window.location.search).has('preview');
const comparisons = new URLSearchParams(window.location.search).has('comparisons');

// A stale tab can request a retired chunk after a rebuild. Never reload
// automatically once the editor may have unsaved work.
class ModuleBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError(error: unknown) {
    if (!/dynamically imported module|module script|preload CSS|loading chunk/i.test(String(error))) throw error;
    return { failed: true };
  }
  render() {
    return this.state.failed ? <p role="alert">Part of Eddy could not load. Check your connection and reload this tab.</p> : this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ModuleBoundary>
      <Suspense fallback={<p role="status">Opening Eddy…</p>}>
        {detached ? <DetachedPreview /> : comparisons ? <Comparisons /> : <SitesWorkspace />}
      </Suspense>
    </ModuleBoundary>
  </StrictMode>,
);
