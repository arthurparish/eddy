import { Sequence } from 'remotion';
import type { CompositionDocument } from './document';
import { DocumentRenderer } from './DocumentRenderer';

/** Retiming is local to export. Shapes, Sequence lifetimes and media share one source clock. */
export function ExportRenderer({ composition, timescale }: { composition: CompositionDocument; timescale: number }) {
  return <Sequence layout="none" playbackRate={timescale} durationInFrames={composition.duration}>
    <DocumentRenderer composition={composition} />
  </Sequence>;
}
