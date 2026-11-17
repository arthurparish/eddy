import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { DocumentPreview } from './DocumentRenderer';
import { resolveProperty, type CompositionDocument, type CompositionElement, type LinearMask, type RadialMask } from './document';
import { maskEndpoints, resolvedLinearMask, resolvedRadialMask } from './mask';

export function FocusedMaskEditor({ composition, element, frame, onChange, onEditEnd, onDone }: {
  composition: CompositionDocument; element: CompositionElement; frame: number;
  onChange: (mask: LinearMask | RadialMask) => void; onEditEnd: () => void; onDone: () => void;
}) {
  const mask = (resolvedRadialMask(element, frame) ?? resolvedLinearMask(element, frame))!;
  const width = Math.max(0.01, resolveProperty(element, 'width', frame)), height = Math.max(0.01, resolveProperty(element, 'height', frame));
  const radial = mask.type === 'radial';
  const radians = mask.angle * Math.PI / 180, c = Math.cos(radians), s = Math.sin(radians);
  const localPoint = (x: number, y: number) => ({ x: mask.x + x * c - y * s, y: mask.y + x * s + y * c });
  const points = mask.type === 'radial' ? [localPoint(0,0), localPoint(mask.radiusX,0), localPoint(0,mask.radiusY), localPoint(0,-mask.radiusY * 1.3)] : maskEndpoints(mask);
  const fit = () => {
    const fitPoints = mask.type === 'radial' ? [...points, ...[-1,1].flatMap(x => [-1,1].map(y => localPoint(x * mask.radiusX, y * mask.radiusY)))] : points;
    const left = Math.min(0, ...fitPoints.map(p => p.x)), top = Math.min(0, ...fitPoints.map(p => p.y));
    const right = Math.max(width, ...fitPoints.map(p => p.x)), bottom = Math.max(height, ...fitPoints.map(p => p.y));
    const padding = Math.max(1, Math.max(right - left, bottom - top) * 0.2);
    return `${left - padding} ${top - padding} ${right - left + padding * 2} ${bottom - top + padding * 2}`;
  };
  const [bounds, setBounds] = useState(fit), [radius, setRadius] = useState(6);
  const svg = useRef<SVGSVGElement>(null), dragging = useRef<number | null>(null);
  const animated = element.tracks.some(track => ['maskX', 'maskY', 'maskAngle', 'maskExtent', 'maskRadiusX', 'maskRadiusY', 'maskSoftness'].includes(track.property) && track.segments.length);
  useLayoutEffect(() => {
    const measure = () => {
      const matrix = svg.current?.getScreenCTM();
      if (matrix) { const next = 8 / Math.max(0.001, Math.hypot(matrix.a, matrix.b)); setRadius(current => Math.abs(current - next) < 0.001 ? current : next); }
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (svg.current) observer.observe(svg.current);
    return () => observer.disconnect();
  }, [bounds, width, height]);
  const changePoint = (index: number, x: number, y: number) => {
    if (animated || !element.mask || element.mask.type === 'none') return;
    if (element.mask.type === 'radial') {
      const dx = x - mask.x, dy = y - mask.y;
      onChange(index === 0 ? { ...element.mask, x, y } : index === 1 ? { ...element.mask, radiusX: Math.max(0.01, dx * c + dy * s) }
        : index === 2 ? { ...element.mask, radiusY: Math.max(0.01, -dx * s + dy * c) }
        : { ...element.mask, angle: Math.atan2(dy, dx) * 180 / Math.PI + 90 });
      return;
    }
    onChange(index === 0 ? { ...element.mask, x, y } : { ...element.mask,
      angle: Math.atan2(y - mask.y, x - mask.x) * 180 / Math.PI,
      extent: Math.max(0.01, Math.hypot(x - mask.x, y - mask.y)) });
  };
  const move = (event: PointerEvent<SVGCircleElement>) => {
    if (dragging.current === null) return;
    const matrix = svg.current?.getScreenCTM();
    if (!matrix) return;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    changePoint(dragging.current, point.x, point.y);
  };
  const finish = () => { dragging.current = null; onEditEnd(); };
  const local: CompositionDocument = { ...composition, width, height, frameOriginX: 0, frameOriginY: 0, background: 'transparent', elements: [{
    ...element, parentId: null, visible: true, inFrame: 0, outFrame: composition.duration, motionPathId: undefined,
    base: { ...element.base, x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, rotationX: 0, rotationY: 0, skewX: 0, skewY: 0, opacity: 1, reveal: 1 },
    tracks: element.tracks.filter(track => !['x', 'y', 'scaleX', 'scaleY', 'rotation', 'rotationX', 'rotationY', 'skewX', 'skewY', 'opacity', 'reveal', 'pathProgress'].includes(track.property)),
  }] };
  return <div className="focused-polygon focused-mask" onKeyDown={event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(); onDone(); }
  }}>
    <div className="geometry-mode-actions"><span>{radial ? 'Radial' : 'Linear'} mask · local coordinates</span><button onClick={() => setBounds(fit())}>Focus</button><button onClick={() => { finish(); onDone(); }}>Done · Esc</button></div>
    {animated && <small className="mask-animation-note">Mask geometry is animated. Edit its transitions to change the guide.</small>}
    <svg ref={svg} viewBox={bounds} aria-label={`Focused ${radial ? 'radial' : 'linear'} mask`} preserveAspectRatio="xMidYMid meet">
      <rect width={width} height={height} fill="#20262f" stroke="#596472" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <foreignObject width={width} height={height} style={{ pointerEvents: 'none' }}><DocumentPreview composition={local} frame={frame} /></foreignObject>
      <line x1={points[0].x} y1={points[0].y} x2={points[1].x} y2={points[1].y} stroke="#63e6d7" strokeWidth={2} vectorEffect="non-scaling-stroke" />
      {mask.type === 'radial' && <g transform={`translate(${mask.x} ${mask.y}) rotate(${mask.angle})`} fill="none" stroke="#63e6d7" pointerEvents="none">
        <ellipse rx={mask.radiusX} ry={mask.radiusY} strokeWidth={2} vectorEffect="non-scaling-stroke" />
        <ellipse rx={mask.radiusX * (1-mask.softness)} ry={mask.radiusY * (1-mask.softness)} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
        <line x1={0} y1={0} x2={0} y2={mask.radiusY} vectorEffect="non-scaling-stroke" />
        <line x1={0} y1={-mask.radiusY} x2={0} y2={-mask.radiusY * 1.3} vectorEffect="non-scaling-stroke" />
      </g>}
      {points.map((point, index) => <circle key={index} cx={point.x} cy={point.y} r={radius} fill={index ? '#63e6d7' : '#ffffff'} stroke="#15202b" strokeWidth={2} vectorEffect="non-scaling-stroke"
        data-mask-handle={index} role="button" tabIndex={animated ? -1 : 0} aria-disabled={animated} aria-label={radial ? ['Mask centre', 'Mask radius X', 'Mask radius Y', 'Mask rotation'][index] : index ? 'Mask end' : 'Mask origin'}
        style={{ cursor: animated ? 'default' : 'grab', touchAction: 'none' }}
        onPointerDown={event => { if (event.button !== 0 || animated) return; event.preventDefault(); event.stopPropagation(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId); dragging.current = index; }}
        onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
        onKeyDown={event => {
          const delta = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[event.key];
          if (!delta || animated) return; event.preventDefault(); event.stopPropagation();
          const step = event.shiftKey ? 10 : 1; changePoint(index, point.x + delta[0] * step, point.y + delta[1] * step);
        }} onKeyUp={onEditEnd} onBlur={onEditEnd}><title>{index ? 'Fade end' : 'Fade origin'} · drag or use arrow keys; Shift moves 10 px</title></circle>)}
    </svg>
  </div>;
}
