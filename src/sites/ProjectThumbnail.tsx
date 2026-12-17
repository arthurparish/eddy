import { useEffect, useRef, useState } from 'react';
import type { CompositionDocument } from '../editor/document';
import { remotionLicenseKey } from './remotionLicense';

// One renderer at a time bounds decoder/memory use as the project grid fills. Cards show the middle frame:
// the first is often blank while entrances play.
let queue = Promise.resolve();
export function ProjectThumbnail({ id, updatedAt }: { id: string; updatedAt: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let output = '';
    setImage(''); setFailed(false);
    const render = async () => {
      controller.signal.throwIfAborted();
      const response = await fetch(`/api/projects/${encodeURIComponent(id)}/workspace`, { signal: controller.signal });
      const saved = await response.json() as { document: CompositionDocument; error?: string };
      if (!response.ok) throw new Error(saved.error ?? 'Preview unavailable.');
      controller.signal.throwIfAborted();
      const [{renderStillOnWeb},{DocumentRenderer}]=await Promise.all([
        import('@remotion/web-renderer'),import('../editor/DocumentRenderer')
      ]);
      controller.signal.throwIfAborted();
      const document = saved.document;
      const still = await renderStillOnWeb({
        composition: { id: 'eddy-project-preview', component: DocumentRenderer, width: document.width, height: document.height, fps: document.fps, durationInFrames: document.duration, defaultProps: { composition: document } },
        inputProps: { composition: document }, frame: Math.floor(Math.max(0, document.duration - 1) / 2), signal: controller.signal, licenseKey: remotionLicenseKey,
      });
      const blob = await still.blob({ format: 'png' });
      controller.signal.throwIfAborted();
      output = URL.createObjectURL(blob); setImage(output);
    };
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      queue = queue.then(render).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    });
    if (host.current) observer.observe(host.current);
    return () => { observer.disconnect(); controller.abort(); if (output) URL.revokeObjectURL(output); };
  }, [id, updatedAt]);
  return <div ref={host} className="project-thumbnail">{image ? <img src={image} alt="Composition preview at frame 0" /> : <span>{failed ? 'Preview unavailable' : 'Loading preview…'}</span>}</div>;
}
