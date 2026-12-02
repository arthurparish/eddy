import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { exportFrameCount } from '../editor/exportTiming';
import type { CompositionDocument } from '../editor/document';
import { encoderReclaimed, exportQualities, renderMp4, type ExportQuality } from './renderMp4';

type SavedRevision = { workspaceRevision: number; document: CompositionDocument };

export type ExportButtonHandle = { start: () => void };

export const ExportButton = forwardRef<ExportButtonHandle, { projectId: string; revision: number; document: CompositionDocument; disabled?: boolean; run?: { id: string; buildId: string } }>(function ExportButton({ projectId, revision, document: visibleDocument, disabled, run }, ref) {
  const [timescale, setTimescale] = useState('1');
  const [quality, setQuality] = useState<ExportQuality>('medium');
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
      setExportFrames(exportFrameCount(document.duration, speed));
      const { blob } = await renderMp4(document, { timescale: speed, quality, signal: controller.signal,
        onProgress: value => { setProgress(value.progress); setRenderedFrames(value.renderedFrames); },
        onRetry: () => { setRetrying(true); setProgress(0); setRenderedFrames(0); } });
      if (controller.signal.aborted) return;
      output.current = URL.createObjectURL(blob);
      setDownload(output.current); setProgress(1);
      const link = window.document.createElement('a');
      link.href = output.current;
      link.download = `${projectId}-${run?.buildId ? `build-${run.buildId}` : `revision-${revision}`}.mp4`;
      window.document.body.append(link); link.click(); link.remove();
    } catch (cause) {
      if (!controller.signal.aborted) setError(encoderReclaimed(cause)
        ? 'The browser released the video encoder. Keep this tab open and try Export MP4 again.'
        : cause instanceof Error ? cause.message : String(cause));
    } finally { if (abort.current === controller) { abort.current = null; if (!output.current) setProgress(null); } }
  };
  useImperativeHandle(ref, () => ({ start: () => void render() }));
  return <div className="sites-export">
    <label className="text-field"><span>Timescale</span><div className="export-timescale"><input aria-label="Export timescale" type="number" min="0" step="0.1" value={timescale} onChange={event => setTimescale(event.target.value)} /><i>×</i></div></label>
    <label className="text-field"><span>Quality</span><select aria-label="Export quality" value={quality} onChange={event => setQuality(event.target.value as ExportQuality)}>{exportQualities.map(value => <option key={value} value={value}>{value === 'very-high' ? 'Very high' : value[0].toUpperCase() + value.slice(1)}{value === 'medium' ? ' (default)' : ''}</option>)}</select></label>
    <p className="export-duration">Output duration <output>{frames === null ? '—' : `${(frames / visibleDocument.fps).toFixed(2)} s`}</output></p>
    {frames === null && <p role="alert">Enter a positive timescale that produces a supported output duration.</p>}
    <button className="sites-primary" disabled={disabled || frames === null || (!run && revision < 1) || progress !== null && progress < 1} onClick={() => void render()}>Export MP4</button>
    {progress !== null && progress < 1 && <><span role="status">{retrying ? 'Rendering again' : 'Rendering'} {Math.round(progress * 100)}% · {renderedFrames} of {exportFrames} frames</span><small className="export-visible-note">Keep this tab visible: browsers slow rendering in hidden tabs.</small><button onClick={() => { abort.current?.abort(); abort.current = null; setProgress(null); }}>Cancel</button></>}
    {download && <a hidden aria-hidden="true" tabIndex={-1} href={download} download={`${projectId}-${exportBuild ? `build-${exportBuild}` : `revision-${exportRevision}`}.mp4`}>Download MP4</a>}
    {download && <span role="status">MP4 ready. The browser will save the file.</span>}
    {error && <span role="alert">{error}</span>}
  </div>;
});
