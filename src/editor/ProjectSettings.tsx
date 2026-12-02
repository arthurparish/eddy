import type { HistoryUpdate } from './useEditorHistory';
import type * as React from 'react';
import { MenuSelect } from './MenuSelect';
import { resizedComposition } from './editorViewModel';
import { NumericInput } from './NumericInput';
import { NumberField } from './InspectorFields';
import type { CompositionDocument } from './document';
import type { MutableRefObject } from 'react';

export type ProjectSettingsProps = {
  serverReadOnly: boolean;
  resolutionName: string;
  commit: (next: HistoryUpdate<CompositionDocument>) => void;
  composition: CompositionDocument;
  commitContinuous: (key: string, next: HistoryUpdate<CompositionDocument>) => void;
  endContinuous: (key?: string) => void;
  reframeMode: boolean;
  playingRef: MutableRefObject<boolean>;
  pausePlayback: () => void;
  setReframeMode: React.Dispatch<React.SetStateAction<boolean>>;
  centreWorking: boolean;
  centreCamera: () => Promise<void>;
  canvasZoom: string;
  setCanvasZoom: React.Dispatch<React.SetStateAction<string>>;
};

export const ProjectSettings = ({ serverReadOnly, resolutionName, commit, composition, commitContinuous, endContinuous, reframeMode, playingRef, pausePlayback, setReframeMode, centreWorking, centreCamera, canvasZoom, setCanvasZoom }: ProjectSettingsProps) => (
  <div className="project-settings">
  <section className="control-section">
    <h2>Canvas</h2>
    <div className="canvas-resolution">
      <label><span>Format</span><MenuSelect disabled={serverReadOnly} value={['1600x900', '1920x1080', '1080x1080', '1080x1350', '1080x1920'].includes(resolutionName) ? resolutionName : 'custom'} onChange={(event) => {
        if (event.target.value === 'custom') return;
        const [width, height] = event.target.value.split('x').map(Number);
        commit((current) => resizedComposition(current, width, height));
      }}><option value="1600x900">16:9 · 1600 × 900</option><option value="1920x1080">16:9 · 1920 × 1080</option><option value="1080x1080">Square · 1080 × 1080</option><option value="1080x1350">Portrait · 1080 × 1350</option><option value="1080x1920">Story · 1080 × 1920</option><option value="custom">Custom</option></MenuSelect></label>
      <label><span>Width</span><NumericInput aria-label="Canvas width" disabled={serverReadOnly} min="320" max="7680" value={composition.width} onCommit={value => commitContinuous('canvas:width', current => resizedComposition(current, value, current.height))} onEditEnd={() => endContinuous('canvas:width')} /></label>
      <i>×</i>
      <label><span>Height</span><NumericInput aria-label="Canvas height" disabled={serverReadOnly} min="320" max="7680" value={composition.height} onCommit={value => commitContinuous('canvas:height', current => resizedComposition(current, current.width, value))} onEditEnd={() => endContinuous('canvas:height')} /></label>
      <button disabled={serverReadOnly} className={reframeMode ? 'is-active' : ''} aria-pressed={reframeMode} title="Show the output frame over the unchanged animation world and drag it to reframe" onClick={() => { if (!reframeMode && playingRef.current) pausePlayback(); setReframeMode((value) => !value); }}>Reframe</button>
      <button disabled={serverReadOnly} title={centreWorking ? 'Cancel Centre calculation' : 'Centre the output frame on the authored composition bounds'} onClick={centreCamera}>{centreWorking ? 'Cancel Centre…' : 'Centre'}</button>
    </div>
  </section>
    <section className="control-section"><h2>Timing</h2><fieldset disabled={serverReadOnly} className="two-column-fields">
      <NumberField label="Frame rate" unit="fps" value={composition.fps} onChange={value => { if(value > 0 && value <= 120) commitContinuous('canvas:fps',current => ({...current,fps:value})); }} onEditEnd={() => endContinuous('canvas:fps')} />
      <NumberField label="Duration" unit="s" step={0.01} value={composition.duration/composition.fps} onChange={value => { const duration=Math.round(value*composition.fps); if(duration >= 1 && duration <= 1_000_000) commitContinuous('canvas:duration',current => ({...current,duration})); }} onEditEnd={() => endContinuous('canvas:duration')} />
    </fieldset></section>
    <section className="control-section"><h2>View</h2><label className="text-field"><span>Canvas zoom</span><MenuSelect aria-label="Canvas zoom" value={canvasZoom} onChange={event => setCanvasZoom(event.target.value)}><option value="fit">Fit composition</option><option value="100">100%</option><option value="50">50%</option><option value="25">25%</option></MenuSelect></label></section>
  </div>
);
