import { useEffect, useRef } from 'react';
import { DocumentRenderer } from '../editor/DocumentRenderer';
import { measureTextLayout } from '../editor/textLayout';
import { assertWebRenderSupported } from '../shared/webRenderSupport';
import { buildSource } from './buildSource';
import { startExecutor, type ExecutorState } from './executorClient';
import { remotionLicenseKey } from './remotionLicense';

let probe: Promise<('build' | 'inspect')[]> | undefined;
let running = 0;
const waiting: (() => void)[] = [];
async function withCapacity<T>(signal: AbortSignal, task: () => Promise<T>) {
  while (running >= 2) {
    await new Promise<void>((resolve, reject) => {
      const wake = () => { signal.removeEventListener('abort', abort); resolve(); };
      const abort = () => { const index = waiting.indexOf(wake); if (index >= 0) waiting.splice(index, 1); reject(signal.reason); };
      signal.addEventListener('abort', abort, { once: true }); waiting.push(wake); if (signal.aborted) abort();
    });
  }
  if (signal.aborted) { waiting.shift()?.(); signal.throwIfAborted(); } running++;
  try { return await task(); } finally { running--; waiting.shift()?.(); }
}
export function ComparisonExecutor({ sessionId, changed, state }: { sessionId: string; changed: () => void; state: (value: ExecutorState) => void }) {
  const callbacks = useRef({ changed, state }); callbacks.current = { changed, state };
  useEffect(() => startExecutor(sessionId, {
    changed: async () => callbacks.current.changed(), state: value => callbacks.current.state(value), available: () => true,
    capabilities: () => probe ??= (async () => {
      await buildSource({ 'project.ts': 'export const projectDefinition = { createDocument: () => ({ ready: true }) };' });
      const { renderStillOnWeb } = await import('@remotion/web-renderer');
      const still = await renderStillOnWeb({ composition: { id: 'comparison-probe', component: () => null, width: 2, height: 2, fps: 30, durationInFrames: 1, defaultProps: {} }, inputProps: {}, frame: 0, licenseKey: remotionLicenseKey });
      await still.blob({ format: 'png' }); return ['build', 'inspect'] as ('build' | 'inspect')[];
    })().catch(error => { probe = undefined; console.error('Executor probe failed', error); throw error; }),
    execute: (operation, signal) => withCapacity(signal, async () => {
      if (operation.kind === 'build') return { document: await buildSource({ ...operation.payload.files, 'sdk/document.ts': operation.payload.sdk }) };
      if (operation.kind !== 'inspect') throw new Error('This comparison executor supports builds and visual inspection.');
      const document = operation.payload.document; assertWebRenderSupported(document);
      if (operation.payload.task === 'text-layout') return { measurements: await measureTextLayout(document, operation.payload.frames[0], operation.payload.elementIds, signal) };
      const { renderStillOnWeb } = await import('@remotion/web-renderer'), images = [];
      for (const [index, frame] of operation.payload.frames.entries()) {
        signal.throwIfAborted();
        const still = await renderStillOnWeb({ composition: { id: 'comparison-inspection', component: DocumentRenderer, width: document.width, height: document.height, fps: document.fps, durationInFrames: document.duration, defaultProps: { composition: document } }, inputProps: { composition: document }, frame, signal, licenseKey: remotionLicenseKey });
        const response = await fetch(`/api/composition/sessions/${sessionId}/operation/${operation.id}/frames/${index}`, { method: 'PUT', headers: { 'Content-Type': 'image/png', 'X-Executor-Id': operation.executorId, 'X-Executor-Attempt': operation.attempt }, body: await still.blob({ format: 'png' }), signal });
        const reference = await response.json(); if (!response.ok) throw new Error(reference.error ?? 'Inspection upload failed.'); images.push(reference);
      }
      return { images };
    }),
  }), [sessionId]);
  return null;
}
