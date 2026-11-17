import { forwardRef, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { CurveEditor, type CurveEditorHandle } from './CurveEditor';
import { MenuSelect } from './MenuSelect';
import { motionProgress, makeSpring, editorValue, propertyMetadata, resolveProperty, type AnimatableProperty, type CompositionElement, type Curve, type MotionEasing, type TransitionSegment } from './document';
import { NumericInput } from './NumericInput';

export const animationLabel = (property: AnimatableProperty, element?: CompositionElement) => property === 'x' ? 'Move X' : property === 'y' ? 'Move Y' : propertyMetadata(property, element).label;
export const easingPresets: { name: string; curve: Curve }[] = [
  { name: 'Constant speed', curve: [0, 0, 1, 1] },
  { name: 'Slow start', curve: [0.42, 0, 1, 1] },
  { name: 'Slow end', curve: [0, 0, 0.58, 1] },
  { name: 'Slow start and end', curve: [0.42, 0, 0.58, 1] },
];
export function EasingPreset({ curve, easing, disabled, onChange, onEasingChange, onChangeEnd }: { curve: Curve; easing?: MotionEasing; disabled: boolean; onChange: (curve: Curve) => void; onEasingChange?: (easing: MotionEasing | undefined) => void; onChangeEnd: () => void }) {
  const preset = easing?.type ?? easingPresets.find(item => item.curve.every((value, index) => Math.abs(value - curve[index]) < 0.0001))?.name ?? 'Custom';
  return <MenuSelect aria-label="Easing preset" disabled={disabled} value={preset} onChange={event => {
    const value=event.target.value, choice=easingPresets.find(item=>item.name===value);
    if(choice) onChange([...choice.curve]);
    else onEasingChange?.(value==='spring'?makeSpring():{type:value as 'bounce'|'elastic'});
    onChangeEnd();
  }}>
    {preset === 'Custom' && <option value="Custom">Custom</option>}{easingPresets.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
    {onEasingChange && ['spring','bounce','elastic'].map(type=><option key={type} value={type}>{type[0].toUpperCase()+type.slice(1)}</option>)}
  </MenuSelect>;
}
export function SpringControls({ easing, disabled, onChange, onChangeEnd }: {easing?: MotionEasing;disabled:boolean;onChange:(easing:MotionEasing)=>void;onChangeEnd:()=>void}) {
  if(easing?.type!=='spring') return null;
  const ratio=easing.damping/(2*Math.sqrt(easing.stiffness*easing.mass)), bounce=Math.max(0,Math.min(1,(1-ratio)/0.85));
  const field=(label:string,value:number,min:number,max:number,step:number,change:(value:number)=>void)=><label className="number-field"><span>{label}</span><div><NumericInput aria-label={label} disabled={disabled} value={value} min={min} max={max} step={step} onCommit={change} onEditEnd={onChangeEnd}/></div></label>;
  return <div className="spring-controls">
    {field('Bounce',Math.round(bounce*100),0,100,1,value=>onChange({...easing,damping:2*Math.sqrt(easing.stiffness*easing.mass)*(1-value/100*0.85)}))}
    <details><summary>Spring physics</summary><div className="two-column-fields">
      {(['stiffness','damping','mass','settling'] as const).map(key=>{const bounds={stiffness:[1,1000,1],damping:[0.1,1000,0.1],mass:[0.1,10,0.1],settling:[0.0001,0.1,0.0001]}[key];return <span key={key}>{field(key[0].toUpperCase()+key.slice(1),easing[key],bounds[0],bounds[1],bounds[2],value=>onChange({...easing,[key]:value}))}</span>;})}
    </div></details>
  </div>;
}
export type AnimationSpeedHandle = { paintFrame: (frame: number) => void };
type SpeedProps = { element: CompositionElement; property: AnimatableProperty; segment: TransitionSegment; frame: number; disabled: boolean; onChange: (curve: Curve) => void; onEasingChange?: (easing:MotionEasing|undefined)=>void; onChangeEnd: () => void };
export const AnimationSpeedEditor = forwardRef<AnimationSpeedHandle, SpeedProps>(function AnimationSpeedEditor({ element, property, segment, frame, disabled, onChange, onEasingChange, onChangeEnd }, ref) {
  const progressReadout = useRef<HTMLOutputElement>(null), readout = useRef<HTMLOutputElement>(null), graph = useRef<CurveEditorHandle>(null);
  const paintFrame = (next: number) => {
    const time = Math.max(0, Math.min(1, (next - segment.start) / (segment.end - segment.start)));
    graph.current?.paintSample(time);
    if (progressReadout.current) progressReadout.current.textContent = 'Time ' + Math.round(time * 100) + '% · Change ' + Math.round(motionProgress(time, segment.curve, segment.easing) * 100) + '%';
    if (readout.current) readout.current.textContent = 'Frame ' + next + ' · ' + Number(editorValue(property, resolveProperty(element, property, next)).toFixed(2)) + ' ' + propertyMetadata(property, element).unit;
  };
  useImperativeHandle(ref, () => ({ paintFrame }));
  useLayoutEffect(() => paintFrame(frame), [frame, element, segment]);
  return <div className="animation-speed-editor"><header className="animation-speed-heading"><h3>Animation speed</h3><div className="animation-speed-readouts"><output ref={progressReadout} aria-label="Animation time and change" /><output ref={readout} aria-label="Current frame and value" /></div></header><CurveEditor ref={graph} detailed disabled={disabled} curve={segment.curve} easing={segment.easing} onChange={onChange} onChangeEnd={onChangeEnd} />{onEasingChange && <SpringControls easing={segment.easing} disabled={disabled} onChange={onEasingChange} onChangeEnd={onChangeEnd}/>}</div>;
});
type Pointer = PointerEvent<HTMLElement>;
export type AnimationHandlers = {
  onStart: (event: Pointer, mode: 'start' | 'end' | 'move') => void;
  onMove: (event: Pointer) => void;
  onFinish: (event?: Pointer) => void;
  onSelect: (event: MouseEvent<HTMLElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  onKeyUp: (event: KeyboardEvent<HTMLElement>) => void;
};
type BarProps = {
  element: CompositionElement;
  property: AnimatableProperty; segment: TransitionSegment; range: { start: number; end: number };
  selected: boolean; dormant?: boolean; disabled: boolean; magnified?: boolean; handlers: AnimationHandlers;
};

export function AnimationBar({ element, property, segment, range, selected, dormant, disabled, magnified, handlers }: BarProps) {
  const root = useRef<HTMLDivElement>(null), label = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(false), [grips, setGrips] = useState(false);
  useLayoutEffect(() => {
    const measure = () => {
      const width = root.current?.getBoundingClientRect().width ?? 0;
      setGrips(width >= 18); setFits(width >= (label.current?.scrollWidth ?? Infinity) + 22);
    };
    measure(); const observer = new ResizeObserver(measure);
    if (root.current) observer.observe(root.current);
    return () => observer.disconnect();
  }, [property]);
  const span = range.end - range.start, left = (segment.start - range.start) / span * 100, end = (segment.end - range.start) / span * 100;
  const colour = propertyMetadata(property, element).colour;
  const number = (value: number) => Number(editorValue(property, value).toFixed(2));
  const change = animationLabel(property, element).toLowerCase();
  const background = magnified ? 'linear-gradient(90deg, ' + [0, 0.25, 0.5, 0.75, 1].map(time => 'color-mix(in srgb, ' + colour + ' ' + Math.round(60 + Math.max(0, Math.min(1, motionProgress(time, segment.curve, segment.easing))) * 40) + '%, #111619) ' + time * 100 + '%').join(', ') + ')' : colour;
  const grip = (mode: 'start' | 'end') => <button className={'transition-handle is-' + mode} aria-label={'Adjust ' + propertyMetadata(property, element).label + ' ' + mode} onClick={event => event.stopPropagation()} onPointerDown={event => handlers.onStart(event, mode)} onPointerMove={handlers.onMove} onPointerUp={handlers.onFinish} onPointerCancel={handlers.onFinish} onLostPointerCapture={handlers.onFinish} onKeyDown={handlers.onKeyDown} onKeyUp={handlers.onKeyUp} />;
  return <>
    <div ref={root} role="button" tabIndex={0} aria-label={animationLabel(property, element) + ': ' + number(segment.from) + ' to ' + number(segment.to) + propertyMetadata(property, element).unit + ', frames ' + segment.start + ' to ' + segment.end}
      className={'property-transition inline-transition ' + (selected ? 'is-selected ' : '') + (dormant ? 'is-dormant ' : '') + (magnified ? 'is-magnified' : '')}
      style={{ left: left + '%', width: (end - left) + '%', background, '--animation-colour': colour } as CSSProperties}
      onPointerDown={disabled ? undefined : event => handlers.onStart(event, 'move')} onPointerMove={handlers.onMove} onPointerUp={handlers.onFinish} onPointerCancel={handlers.onFinish} onLostPointerCapture={handlers.onFinish}
      onClick={handlers.onSelect} onKeyDown={handlers.onKeyDown} onKeyUp={handlers.onKeyUp}>
      {grips && !disabled && grip('start')}
      <span ref={label} className="animation-type" style={{ visibility: fits ? 'visible' : 'hidden' }}>{animationLabel(property, element)}</span>
      {grips && !disabled && grip('end')}
    </div>
    {!magnified && <span className="transition-change" style={{ left: 'calc(' + end + '% + 8px)' }}><span>{property === 'x' || property === 'y' ? property : change}:</span><b>{number(segment.from)} <i>→</i> {number(segment.to)}</b><small>{propertyMetadata(property, element).unit}</small>{dormant && <small>Outside range</small>}</span>}
  </>;
}

export type TimelineMagnifierHandle = { paintFrame: (frame: number) => void };
type MagnifierProps = {
  element: CompositionElement; property: AnimatableProperty; segment: TransitionSegment; duration: number; fps: number; frame: number; disabled: boolean;
  handlers: AnimationHandlers; onSeek: (frame: number) => void; onCurveChange: (curve: Curve) => void; onEasingChange?: (easing:MotionEasing|undefined)=>void; onCurveEnd: () => void; onShowInspector: () => void; onClose: () => void;
};
export const TimelineMagnifier = forwardRef<TimelineMagnifierHandle, MagnifierProps>(function TimelineMagnifier({ element, property, segment, duration, fps, frame, disabled, handlers, onSeek, onCurveChange, onEasingChange, onCurveEnd, onShowInspector, onClose }, ref) {
  // Freeze the time scale for this selection so a resize never moves its ruler.
  const range = useMemo(() => { const padding = Math.max(1, Math.ceil((segment.end - segment.start) / 2)); return { start: Math.max(0, segment.start - padding), end: Math.min(duration, segment.end + padding) }; }, [segment.id, duration]);
  const playhead = useRef<HTMLElement>(null), speedEditor = useRef<AnimationSpeedHandle>(null);
  const paintFrame = (next: number) => {
    const percent = (next - range.start) / (range.end - range.start) * 100;
    if (playhead.current) { playhead.current.style.left = percent + '%'; playhead.current.hidden = percent < 0 || percent > 100; }
    speedEditor.current?.paintFrame(next);
  };
  useImperativeHandle(ref, () => ({ paintFrame }));
  useLayoutEffect(() => paintFrame(frame), [frame, element, segment, range]);
  const step = Math.max(1, Math.ceil((range.end - range.start) / 8));
  const ticks = Array.from({ length: Math.floor((range.end - range.start) / step) + 1 }, (_, index) => range.start + index * step);
  return <section className="timeline-magnifier" aria-label="Animation magnifier">
    <div className="magnifier-heading">
      <b><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6" /><path d="m15 15 6 6" /></svg>Magnify</b>
      <span className="magnifier-selection">{element.name} · {animationLabel(property, element)}</span>
      <button className="magnifier-show-inspector" onClick={onShowInspector}>Show in inspector</button>
      <span className="magnifier-change"><b>{Number(editorValue(property, segment.from).toFixed(2))} → {Number(editorValue(property, segment.to).toFixed(2))}</b><small>{propertyMetadata(property, element).unit}</small></span>
      <span className="magnifier-frame-range">Frames <b>{segment.start} → {segment.end}</b></span>
      <EasingPreset curve={segment.curve} easing={segment.easing} disabled={disabled} onChange={onCurveChange} onEasingChange={onEasingChange} onChangeEnd={onCurveEnd} />
      <button className="magnifier-close" aria-label="Close magnifier" onClick={onClose}>×</button>
    </div>
    <div className="magnifier-body">
      <div className="magnifier-time">
        <div className="magnifier-ruler">{ticks.map(tick => <span key={tick} style={{ left: (tick - range.start) / (range.end - range.start) * 100 + '%' }}>{tick}</span>)}</div>
        <div className="magnifier-track" data-time-track data-frame-start={range.start} data-frame-end={range.end} onClick={event => { const box = event.currentTarget.getBoundingClientRect(); onSeek(range.start + (event.clientX - box.left) / box.width * (range.end - range.start)); }}>
          <AnimationBar element={element} property={property} segment={segment} range={range} selected disabled={disabled} magnified handlers={handlers} /><em ref={playhead} className="magnifier-playhead" />
        </div>
        <div className="magnifier-duration" style={{ marginLeft: (segment.start - range.start) / (range.end - range.start) * 100 + '%', width: (segment.end - segment.start) / (range.end - range.start) * 100 + '%' }}><span>←</span><b>{segment.end - segment.start} {segment.end - segment.start === 1 ? 'frame' : 'frames'} <small>({((segment.end - segment.start) / fps).toFixed(2)} s)</small></b><span>→</span></div>
      </div>
      <div className="magnifier-curve"><AnimationSpeedEditor ref={speedEditor} element={element} property={property} segment={segment} frame={frame} disabled={disabled} onChange={onCurveChange} onEasingChange={onEasingChange} onChangeEnd={onCurveEnd} /></div>
    </div>
  </section>;
});
