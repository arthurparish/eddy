import { Component, lazy, StrictMode, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { SitesWorkspace } from './SitesWorkspace';
import { DetachedPreview } from '../editor/DetachedPreview';

// Comparisons loads only when its page is opened.
const Comparisons = lazy(() => import('./Comparisons').then(module => ({ default: module.Comparisons })));

const detached = new URLSearchParams(window.location.search).has('preview');
const comparisons = new URLSearchParams(window.location.search).has('comparisons');

// A stale tab can request a retired chunk after a republish. Never reload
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
      {detached ? <DetachedPreview /> : comparisons ? <Suspense fallback={null}><Comparisons /></Suspense> : <SitesWorkspace />}
    </ModuleBoundary>
  </StrictMode>,
);
