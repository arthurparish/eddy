import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ExportRenderer } from '../editor/ExportRenderer';
import { exportFrameCount } from '../editor/exportTiming';
import { audibleClips } from '../editor/mediaClips';
import type { CompositionDocument } from '../editor/document';
import { assertWebRenderSupported } from '../shared/webRenderSupport';
import { remotionLicenseKey } from './remotionLicense';

type SavedRevision = { workspaceRevision: number; document: CompositionDocument };

export type ExportButtonHandle = { start: () => void };

export const ExportButton = forwardRef<ExportButtonHandle, { projectId: string; revision: number; document: CompositionDocument; disabled?: boolean; run?: { id: string; buildId: string } }>(function ExportButton({ projectId, revision, document: visibleDocument, disabled, run }, ref) {
  const [timescale, setTimescale] = useState('1');
  let frames: number | null = null;
  try { frames = exportFrameCount(visibleDocument.duration, Number(timescale)); } catch { /* Invalid drafts remain editable. */ }
  const [progress, setProgress] = useState<number | null>(null);
  const [renderedFrames, setRenderedFrames] = useState(0);
  const [exportFrames, setExportFrames] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState('');
  const [download, setDownload] = useState('');
  const [exportRevision, setExportRevision] = useState(revision);
  const [exportBuild, setExportBuild] = useState('');
  const abort = useRef<AbortController | null>(null);
  const output = useRef('');
  useEffect(() => () => { abort.current?.abort(); if (output.current) URL.revokeObjectURL(output.current); }, []);
  useEffect(() => {
    setError(''); setDownload(''); setProgress(null);
    if (output.current) URL.revokeObjectURL(output.current); output.current = '';
    return () => { abort.current?.abort(); abort.current = null; };
  }, [projectId]);
  const render = async () => {
    if (abort.current || disabled || frames === null || !run && revision < 1) return;
    const speed = Number(timescale);
    const controller = new AbortController(); abort.current = controller; setProgress(0); setRenderedFrames(0); setExportFrames(frames); setRetrying(false); setError(''); setDownload('');
    setExportRevision(revision);
    setExportBuild(run?.buildId ?? '');
    if (output.current) URL.revokeObjectURL(output.current); output.current = '';
    try {
      const response = await fetch(run ? `/api/composition/sessions/${run.id}/build/${run.buildId}` : `/api/projects/${projectId}/revisions/${revision}`, { signal: controller.signal });
      const saved = await response.json() as SavedRevision & { id?: string; error?: string };
      if (!response.ok) throw new Error(saved.error ?? `Revision request failed (${response.status}).`);
      if (run ? saved.id !== run.buildId : saved.workspaceRevision !== revision) throw new Error('The selected composition changed. Reload before exporting.');
      const document = saved.document;
      const durationInFrames = exportFrameCount(document.duration, speed);
      setExportFrames(durationInFrames);
      assertWebRenderSupported(document);
      const muted = audibleClips(document).length === 0;
      const { canRenderMediaOnWeb, renderMediaOnWeb } = await import('@remotion/web-renderer');
      const capability = await canRenderMediaOnWeb({ width: document.width, height: document.height, container: 'mp4', videoCodec: 'h264', audioCodec: muted ? null : 'aac', muted });
      if (!capability.canRender) throw new Error(`This browser cannot export H.264 MP4: ${capability.issues.filter(issue => issue.severity === 'error').map(issue => issue.message).join(' ')}`);
      const renderExport = (hardwareAcceleration: 'no-preference' | 'prefer-software') => renderMediaOnWeb({
        composition: { id: 'eddy-export', component: ExportRenderer, width: document.width, height: document.height, fps: document.fps, durationInFrames, defaultProps: { composition: document, timescale: speed } },
        inputProps: { composition: document, timescale: speed }, container: 'mp4', videoCodec: 'h264', audioCodec: muted ? null : 'aac', muted, signal: controller.signal,
        licenseKey: remotionLicenseKey, hardwareAcceleration,
        onProgress: value => { if (!controller.signal.aborted) { setProgress(value.progress); setRenderedFrames(value.renderedFrames); } },
      });
      let result;
      try {
        result = await renderExport('no-preference');
      } catch (cause) {
        if (controller.signal.aborted || !(cause instanceof Error) || cause.name !== 'QuotaExceededError' || !/codec.*reclaim/i.test(cause.message)) throw cause;
        // Restart the same immutable export once, preferring an encoder outside the hardware pool.
        setRetrying(true); setProgress(0); setRenderedFrames(0);
        result = await renderExport('prefer-software');
      }
      if (controller.signal.aborted) return;
      const blob = await result.getBlob();
      if (controller.signal.aborted) return;
      output.current = URL.createObjectURL(blob);
      setDownload(output.current); setProgress(1);
      const link = window.document.createElement('a');
      link.href = output.current;
      link.download = `${projectId}-${run?.buildId ? `build-${run.buildId}` : `revision-${revision}`}.mp4`;
      window.document.body.append(link); link.click(); link.remove();
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error && cause.name === 'QuotaExceededError' && /codec.*reclaim/i.test(cause.message)
        ? 'The browser released the video encoder. Keep this tab open and try Export MP4 again.'
        : cause instanceof Error ? cause.message : String(cause));
    } finally { if (abort.current === controller) { abort.current = null; if (!output.current) setProgress(null); } }
  };
  useImperativeHandle(ref, () => ({ start: () => void render() }));
  return <div className="sites-export">
    <label className="text-field"><span>Timescale</span><div className="export-timescale"><input aria-label="Export timescale" type="number" min="0" step="0.1" value={timescale} onChange={event => setTimescale(event.target.value)} /><i>×</i></div></label>
    <p className="export-duration">Output duration <output>{frames === null ? '—' : `${(frames / visibleDocument.fps).toFixed(2)} s`}</output></p>
    {frames === null && <p role="alert">Enter a positive timescale that produces a supported output duration.</p>}
    <button className="sites-primary" disabled={disabled || frames === null || (!run && revision < 1) || progress !== null && progress < 1} onClick={() => void render()}>Export MP4</button>
    {progress !== null && progress < 1 && <><span role="status">{retrying ? 'Rendering again' : 'Rendering'} {Math.round(progress * 100)}% · {renderedFrames} of {exportFrames} frames</span><button onClick={() => { abort.current?.abort(); abort.current = null; setProgress(null); }}>Cancel</button></>}
    {download && <a hidden aria-hidden="true" tabIndex={-1} href={download} download={`${projectId}-${exportBuild ? `build-${exportBuild}` : `revision-${exportRevision}`}.mp4`}>Download MP4</a>}
    {download && <span role="status">MP4 ready. The browser will save the file.</span>}
    {error && <span role="alert">{error}</span>}
  </div>;
});
