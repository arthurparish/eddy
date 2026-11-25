import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { SitesWorkspace } from './SitesWorkspace';
import { DetachedPreview } from '../editor/DetachedPreview';
import { Comparisons } from './Comparisons';

const detached = new URLSearchParams(window.location.search).has('preview');
const comparisons = new URLSearchParams(window.location.search).has('comparisons');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {detached ? <DetachedPreview /> : comparisons ? <Comparisons /> : <SitesWorkspace />}
  </StrictMode>,
);
