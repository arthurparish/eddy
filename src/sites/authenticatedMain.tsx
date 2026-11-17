import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { SitesWorkspace } from './SitesWorkspace';
import { DetachedPreview } from '../editor/DetachedPreview';
import { Benchmarks, BenchmarkEvaluator } from './Benchmarks';
import { Comparisons } from './Comparisons';

const detached = new URLSearchParams(window.location.search).has('preview');
const benchmarks = new URLSearchParams(window.location.search).has('benchmarks');
const evaluation = new URLSearchParams(window.location.search).get('evaluate');
const comparisons = new URLSearchParams(window.location.search).has('comparisons');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {detached ? <DetachedPreview /> : comparisons ? <Comparisons /> : evaluation ? <BenchmarkEvaluator runId={evaluation} /> : benchmarks ? <Benchmarks /> : <SitesWorkspace />}
  </StrictMode>,
);
