import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { motionProgress, type Curve, type MotionEasing } from './document';
import { NumericInput } from './NumericInput';

export type CurveEditorHandle = { paintSample: (time: number) => void };
type Props = { curve: Curve; easing?: MotionEasing; onChange: (curve: Curve) => void; onChangeEnd?: () => void; detailed?: boolean; disabled?: boolean };

export const CurveEditor = forwardRef<CurveEditorHandle, Props>(function CurveEditor({ curve, easing, onChange, onChangeEnd, detailed = false, disabled = false }, ref) {
  const curveProgress = (time: number, current: Curve) => motionProgress(time, current, easing);
  const width = detailed ? 360 : 310, height = detailed ? 184 : 166;
  const left = detailed ? 42 : 18, top = 18, right = width - 18, bottom = height - (detailed ? 32 : 18);
  const point = (x: number, y: number) => ({ x: left + x * (right - left), y: top + (1 - y) * (bottom - top) });
  const svgRef = useRef<SVGSVGElement>(null);
  const sampleRef = useRef<SVGCircleElement>(null);
  const [dragging, setDragging] = useState<0 | 1 | null>(null);
  const start = point(0, 0), end = point(1, 1), first = point(curve[0], curve[1]), second = point(curve[2], curve[3]);
  useImperativeHandle(ref, () => ({ paintSample(time) {
    const progress = Math.max(0, Math.min(1, time)), change = curveProgress(progress, curve), location = point(progress, change);
    sampleRef.current?.setAttribute('cx', String(location.x));
    sampleRef.current?.setAttribute('cy', String(location.y));
  } }));
  const changeHandle = (index: number, value: number) => {
    if (disabled || !Number.isFinite(value)) return;
    const next: Curve = [...curve];
    next[index] = Math.min(index % 2 ? 1.4 : 1, Math.max(index % 2 ? -0.4 : 0, value)); onChange(next);
  };
  const begin = (index: 0 | 1, event: PointerEvent<SVGCircleElement>) => {
    if (disabled) return;
    event.preventDefault(); event.stopPropagation(); svgRef.current?.setPointerCapture(event.pointerId); setDragging(index);
  };
  const move = (event: PointerEvent<SVGSVGElement>) => {
    if (dragging === null || disabled) return;
    const matrix = event.currentTarget.getScreenCTM();
    if (!matrix) return;
    // Include SVG scaling and letterboxing when converting pointer coordinates.
    const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    const next: Curve = [...curve], index = dragging * 2;
    next[index] = Math.max(0, Math.min(1, (x - left) / (right - left)));
    next[index + 1] = Math.max(-0.4, Math.min(1.4, 1 - (y - top) / (bottom - top))); onChange(next);
  };
  const finish = () => { if (dragging !== null) onChangeEnd?.(); setDragging(null); };
  const keyboard = (index: 0 | 1, event: KeyboardEvent<SVGCircleElement>) => {
    const delta = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowDown: [0, -1], ArrowUp: [0, 1] } as Record<string, number[]>)[event.key];
    if (!delta || disabled) return;
    event.preventDefault(); event.stopPropagation();
    const next: Curve = [...curve], step = event.shiftKey ? 0.1 : 0.01;
    next[index * 2] = Math.max(0, Math.min(1, next[index * 2] + delta[0] * step));
    next[index * 2 + 1] = Math.max(-0.4, Math.min(1.4, next[index * 2 + 1] + delta[1] * step)); onChange(next);
  };
  return <div className={'curve-editor ' + (detailed ? 'is-detailed' : '')}>
    <svg ref={svgRef} viewBox={'0 0 ' + width + ' ' + height} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} aria-label="Animation speed graph">
      {[0, 0.25, 0.5, 0.75, 1].map(tick => <g key={tick}><line x1={point(tick, 0).x} y1={top} x2={point(tick, 0).x} y2={bottom} className="curve-grid" /><line x1={left} y1={point(0, tick).y} x2={right} y2={point(0, tick).y} className="curve-grid" /></g>)}
      {detailed && <>
        {[0, 0.5, 1].map(tick => <g key={tick}><text x={left - 6} y={point(0, tick).y + 3} textAnchor="end" className="curve-tick">{tick * 100}%</text><text x={point(tick, 0).x} y={bottom + 13} textAnchor="middle" className="curve-tick">{tick * 100}%</text></g>)}
        <text x={(left + right) / 2} y={height - 3} textAnchor="middle" className="curve-axis-label">Time (%)</text>
        <text transform={'translate(10 ' + (top + bottom) / 2 + ') rotate(-90)'} textAnchor="middle" className="curve-axis-label">Change (%)</text>
      </>}
      {!easing && <><line x1={start.x} y1={start.y} x2={first.x} y2={first.y} className="curve-handle-line" />
      <line x1={end.x} y1={end.y} x2={second.x} y2={second.y} className="curve-handle-line" /></>}
      <path d={easing ? Array.from({length:161},(_,index) => {const p=point(index/160,motionProgress(index/160,curve,easing));return `${index?'L':'M'} ${p.x} ${p.y}`;}).join(' ') : 'M ' + start.x + ' ' + start.y + ' C ' + first.x + ' ' + first.y + ', ' + second.x + ' ' + second.y + ', ' + end.x + ' ' + end.y} className="curve-path" />
      <circle cx={start.x} cy={start.y} r="3" className="curve-endpoint" /><circle cx={end.x} cy={end.y} r="3" className="curve-endpoint" />
      {!easing && [first, second].map((location, index) => <circle key={index} cx={location.x} cy={location.y} r="6" className="curve-control" role="slider" tabIndex={disabled ? -1 : 0} aria-disabled={disabled} aria-label={'Curve handle ' + (index + 1)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(curve[index * 2] * 100)} aria-valuetext={'Time ' + Math.round(curve[index * 2] * 100) + '%, change ' + Math.round(curve[index * 2 + 1] * 100) + '%'} onPointerDown={event => begin(index as 0 | 1, event)} onKeyDown={event => keyboard(index as 0 | 1, event)} onKeyUp={event => { if (event.key.startsWith('Arrow')) onChangeEnd?.(); }} onBlur={onChangeEnd} />)}
      {detailed && <circle ref={sampleRef} cx={point(0.5, curveProgress(0.5, curve)).x} cy={point(0.5, curveProgress(0.5, curve)).y} r="4" className="curve-sample" />}
    </svg>
    {!detailed && !easing && <><div className="curve-axis"><span>Start</span><span>End</span></div><div className="curve-coordinates">
      {curve.map((value, index) => <label key={index}>Handle {index < 2 ? 1 : 2} {index % 2 ? 'Y' : 'X'}<NumericInput aria-label={'Curve handle ' + (index < 2 ? 1 : 2) + ' ' + (index % 2 ? 'Y' : 'X')} disabled={disabled} step="0.01" min={index % 2 ? -0.4 : 0} max={index % 2 ? 1.4 : 1} value={value} onCommit={next => changeHandle(index, next)} onEditEnd={onChangeEnd} /></label>)}
    </div></>}
  </div>;
});
