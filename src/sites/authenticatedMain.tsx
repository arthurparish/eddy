import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { SitesWorkspace } from './SitesWorkspace';
import { DetachedPreview } from '../editor/DetachedPreview';

// Comparisons loads only when its page is opened.
const Comparisons = lazy(() => import('./Comparisons').then(module => ({ default: module.Comparisons })));

const detached = new URLSearchParams(window.location.search).has('preview');
const comparisons = new URLSearchParams(window.location.search).has('comparisons');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {detached ? <DetachedPreview /> : comparisons ? <Suspense fallback={null}><Comparisons /></Suspense> : <SitesWorkspace />}
  </StrictMode>,
);
