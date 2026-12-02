import { useEffect, useMemo, useRef, useState } from 'react';
import { NumericInput } from './NumericInput';
import { resolveProperty, type CompositionElement } from './document';
import { normaliseImageSourceInput, resolveImageSource } from './imageSource';

export const NumberField = ({ label, value, unit, step = 1, min, max, status, onChange, onEditEnd }: { label: string; value: number; unit?: string; step?: number; min?: number; max?: number; status?: string; onChange: (value: number) => void; onEditEnd?: () => void }) => {
  const displayValue = Number.isFinite(value) ? value : 0;
  return <label className={`number-field ${status ? 'is-animated-value' : ''}`}>
    <span>{label}{status && <em title={`${status}. The input sets the default value. A transition sets the canvas value at this frame.`}>{status}</em>}</span>
    <div><NumericInput aria-label={label} min={min} max={max} value={Number(displayValue.toFixed(step < 1 ? Math.ceil(-Math.log10(step)) : 2))} step={step} onCommit={onChange} onEditEnd={onEditEnd} />{unit && <i>{unit}</i>}</div>
  </label>;
};

export const ColourField = ({ label, value, onChange, onEditEnd }: { label: string; value: string; onChange: (value: string) => void; onEditEnd?: () => void }) => (
  <label className="colour-field">
    <span>{label}</span>
    <input type="color" value={value.startsWith('#') && value.length === 7 ? value : '#ffffff'} onChange={(event) => onChange(event.target.value)} onBlur={onEditEnd} />
    <input aria-label={`${label} value`} value={value} onChange={(event) => onChange(event.target.value)} onBlur={onEditEnd} />
  </label>
);

export const TextContentField = ({ value, onCommit, onEditEnd }: { value: string; onCommit: (value: string) => void; onEditEnd: () => void }) => {
  const [draft, setDraft] = useState(value);
  const commitRef = useRef(onCommit);
  const editEndRef = useRef(onEditEnd);
  const timerRef = useRef<number | null>(null);
  commitRef.current = onCommit;
  editEndRef.current = onEditEnd;

  useEffect(() => setDraft(value), [value]);

  useEffect(() => {
    if (draft === value) return;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      commitRef.current(draft);
    }, 180);
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = null;
    };
  }, [draft, value]);

  const finish = () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    if (draft !== value) commitRef.current(draft);
    editEndRef.current();
  };

  return <label className="text-field"><span>Text</span><textarea value={draft} rows={4} onChange={(event) => setDraft(event.target.value)} onBlur={finish} /></label>;
};

export const ShapeElementPreview = ({ element, frame }: { element: CompositionElement; frame: number }) => {
  const width = Math.max(1, resolveProperty(element, 'width', frame) * resolveProperty(element, 'scaleX', frame));
  const height = Math.max(1, resolveProperty(element, 'height', frame) * resolveProperty(element, 'scaleY', frame));
  const appearance = element.shapeAppearance!;
  const maxDimension = Math.max(width, height);
  const previewScale = Math.min(1, 120 / maxDimension);
  return <div className="element-isolation-preview">
    <span>Element preview · frame {frame}</span>
    <div className="element-preview-stage">
      <div style={{
        width: Math.max(8, width * previewScale),
        height: Math.max(8, height * previewScale),
        background: appearance.fill,
        border: appearance.borderWidth ? `${Math.max(1, appearance.borderWidth * previewScale)}px solid ${appearance.borderColor}` : undefined,
        borderRadius: appearance.ellipse ? '50%' : Math.min(60, appearance.radius * previewScale),
        transform: `perspective(600px) rotateX(${resolveProperty(element, 'rotationX', frame)}deg) rotateY(${resolveProperty(element, 'rotationY', frame)}deg) rotateZ(${resolveProperty(element, 'rotation', frame)}deg) skew(${resolveProperty(element, 'skewX', frame)}deg, ${resolveProperty(element, 'skewY', frame)}deg)`,
        transformStyle: 'preserve-3d',
        opacity: resolveProperty(element, 'opacity', frame),
      }} />
    </div>
  </div>;
};

export const ImageSourceField = ({ value, onCommit, video = false }: { value: string; onCommit: (value: string) => void; video?: boolean }) => {
  const [draft, setDraft] = useState(value);

  useEffect(() => setDraft(value), [value]);
  const result = useMemo(() => normaliseImageSourceInput(draft), [draft]);
  const apply = () => {
    if (result.error) return;
    setDraft(result.value);
    if (result.value !== value) onCommit(result.value);
  };
  const addressField = <>
    <label className="text-field"><span>{video ? 'Video URL' : 'Image URL'}</span><input value={draft} spellCheck={false} autoCapitalize="none" autoCorrect="off" placeholder="/api/projects/…/assets/…" onChange={(event) => setDraft(event.target.value)} onBlur={apply} onKeyDown={(event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        apply();
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setDraft(value);
      }
    }} /></label>
    <div className={`image-source-status ${result.error ? 'is-error' : ''}`}><span>{result.error ?? result.note}</span><button type="button" disabled={Boolean(result.error) || result.value === value} onMouseDown={(event) => event.preventDefault()} onClick={apply}>Apply</button></div>
  </>;
  return <div className="image-source-control">
      <small>Choose and use assets in Media.</small>
      <details className="sites-image-address"><summary>{video ? 'Video address' : 'Image address'}</summary>{addressField}</details>
  </div>;
};

export const ImageElementPreview = ({ element }: { element: CompositionElement }) => {
  const source = resolveImageSource(element.imageAppearance?.src ?? '');
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [source]);
  return <div className="element-isolation-preview">
    <span>Element preview</span>
    <div className="element-preview-stage">
      {source && !failed
        ? <img key={source} src={source} alt="" onError={() => setFailed(true)} style={{ maxWidth: '88%', maxHeight: '88%', objectFit: element.imageAppearance?.fit ?? 'contain', borderRadius: element.imageAppearance?.radius ?? 0 }} />
        : <div className="image-preview-empty"><b>{failed ? 'Image unavailable' : 'No image selected'}</b></div>}
    </div>
  </div>;
};
