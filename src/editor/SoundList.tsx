import type { AudioMix, CompositionDocument, CompositionElement } from './document';
import { elementDisplayName } from './editorViewModel';
import { NumberField } from './InspectorFields';
import { clipAudio } from './mediaClips';

/**
 * Every clip that can make sound, in one place: gain and mute here, fades and trimming in Magnify. A video whose sound
 * isn't on yet offers Enable sound; one with sound offers Detach audio. Acting on a clip selects it.
 */
export function SoundList({ document, readOnly, busy, onMix, onEnable, onDetach, onMagnify, onEditEnd }: {
  document: CompositionDocument;
  readOnly: boolean;
  busy: boolean;
  onMix: (element: CompositionElement, mix: AudioMix, historyKey?: string) => void;
  onEnable: (element: CompositionElement) => void;
  onDetach: (element: CompositionElement) => void;
  onMagnify: (element: CompositionElement) => void;
  onEditEnd: (historyKey: string) => void;
}) {
  const clips = document.elements.filter(element => element.kind === 'audio' || element.kind === 'video');
  return <section className="sound-list" aria-label="Sound">
    <h2>Sound</h2>
    {!clips.length && <p className="section-note">No audio or video clips yet. Insert audio from Media, or a Script segment's speech below.</p>}
    {clips.length > 0 && !document.audioEnabled && <p className="section-note">Sound is off for this older composition. Enable it on any clip; clips that had none stay muted.</p>}
    <ul>
      {clips.map(element => {
        const audio = document.audioEnabled ? clipAudio(element) : undefined;
        const locked = readOnly || element.locked;
        const key = `sound:${element.id}:gain`;
        return <li key={element.id} className="sound-clip" data-element-id={element.id}>
          <b title={elementDisplayName(element.name)}>{elementDisplayName(element.name)}</b><small>{element.kind}</small>
          {audio ? <>
            <NumberField label="Gain" step={0.05} min={0} max={4} disabled={locked} value={audio.gain} onChange={gain => onMix(element, { ...audio, gain }, key)} onEditEnd={() => onEditEnd(key)} />
            <label className="sound-mute"><input type="checkbox" aria-label={`Mute ${elementDisplayName(element.name)}`} disabled={locked} checked={audio.muted} onChange={event => onMix(element, { ...audio, muted: event.target.checked })} />Mute</label>
          </> : <button type="button" disabled={locked || busy} onClick={() => onEnable(element)}>{busy ? 'Reading audio…' : 'Enable sound'}</button>}
          <span className="sound-actions">
            {element.kind === 'video' && audio && <button type="button" disabled={locked || busy} onClick={() => onDetach(element)}>Detach audio</button>}
            <button type="button" onClick={() => onMagnify(element)} title="Fades, trimming and listening">Magnify…</button>
          </span>
        </li>;
      })}
    </ul>
  </section>;
}
