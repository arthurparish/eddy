import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CompositionElement } from './document';
import { motionKeys, motionTrail, moveMotionKey } from './motionTrail';

export type MotionEditing = { selected: number; onSelect: (index: number) => void; onChange: (element: CompositionElement) => void; onEnd: () => void };

/**
 * The layer's X and Y animation as one path. The route is drawn with a dot per frame (close dots are slow, spread dots
 * fast) and a handle at each key; drag a handle, or use the arrow keys (⇧ ×10), to move X and Y together at that key.
 * Top-level layers show the frame; nested ones use their parent's coordinates.
 */
export function FocusedMotionEditor({ element, width, height, fps, onDone, editing }: { element: CompositionElement; width: number; height: number; fps: number; onDone: () => void; editing: MotionEditing }) {
  const keys = useMemo(() => motionKeys(element), [element]), trail = useMemo(() => motionTrail(element), [element]);
  const topLevel = element.parentId === null, group = useRef<SVGGElement>(null);
  const drag = useRef<{ frame: number; origin: CompositionElement; start: DOMPoint } | null>(null);
  const fit = () => {
    const xs = [...trail.map(p => p.x), ...(topLevel ? [0, width] : [])], ys = [...trail.map(p => p.y), ...(topLevel ? [0, height] : [])];
    const left = Math.min(...xs), top = Math.min(...ys), w = Math.max(...xs) - left, h = Math.max(...ys) - top, pad = Math.max(16, Math.max(w, h) * 0.08);
    return `${left - pad} ${top - pad} ${Math.max(1, w) + pad * 2} ${Math.max(1, h) + pad * 2}`;
  };
  const [bounds, setBounds] = useState(fit), [unit, setUnit] = useState(1);
  useLayoutEffect(() => {
    const measure = () => { const m = group.current?.getScreenCTM(); if (m) { const scale = Math.min(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d)); if (scale > 1e-8) setUnit(v => Math.abs(v - 1 / scale) < 1e-6 ? v : 1 / scale); } };
    measure(); const observer = new ResizeObserver(measure), svg = group.current?.ownerSVGElement;
    if (svg) observer.observe(svg); return () => observer.disconnect();
  }, [bounds]);
  const local = (x: number, y: number) => { const m = group.current?.getScreenCTM(); return m ? new DOMPoint(x, y).matrixTransform(m.inverse()) : null; };
  const finish = () => { if (drag.current) { drag.current = null; editing.onEnd(); } };
  const chosen = keys[Math.min(editing.selected, keys.length - 1)];
  const nudge = (dx: number, dy: number) => { if (chosen) editing.onChange(moveMotionKey(element, chosen.frame, dx, dy)); };
  return <div className="focused-polygon focused-motion" onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(); onDone(); } }}>
    <div className="geometry-mode-actions">
      <span>{chosen ? `Motion path · key ${keys.indexOf(chosen) + 1} of ${keys.length} at ${(chosen.frame / fps).toFixed(2)} s · X ${Math.round(chosen.x)} Y ${Math.round(chosen.y)}` : 'Motion path'}{topLevel ? '' : ' · parent coordinates'}</span>
      <button onClick={() => setBounds(fit())}>Focus</button><button onClick={onDone}>Done · Esc</button>
    </div>
    <svg viewBox={bounds} aria-label="Motion path" preserveAspectRatio="xMidYMid meet">
      {topLevel && <rect x={0} y={0} width={width} height={height} fill="#ffffff08" stroke="#ffffff40" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
      <polyline points={trail.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke="#63e6d7" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      {trail.map(p => <circle key={p.frame} cx={p.x} cy={p.y} r={1.6 * unit} fill="#63e6d7" opacity={0.7} />)}
      <g ref={group} data-motion-editor>
        {keys.map((key, index) => <circle key={key.frame} data-motion-key={index} cx={key.x} cy={key.y} r={7 * unit}
          fill={key === chosen ? '#fff' : '#17d8ca'} stroke="#17212a" strokeWidth={1.5} vectorEffect="non-scaling-stroke"
          tabIndex={0} role="button" aria-label={`Motion key ${index + 1} at ${(key.frame / fps).toFixed(2)} s`} aria-pressed={key === chosen}
          style={{ pointerEvents: 'all', cursor: 'grab', touchAction: 'none' }} onFocus={() => editing.onSelect(index)}
          onPointerDown={e => { if (e.button !== 0) return; e.preventDefault(); e.stopPropagation(); editing.onSelect(index); e.currentTarget.focus(); const start = local(e.clientX, e.clientY); if (start) { drag.current = { frame: key.frame, origin: element, start }; e.currentTarget.setPointerCapture(e.pointerId); } }}
          onPointerMove={e => { const active = drag.current; if (!active) return; const q = local(e.clientX, e.clientY); if (q) editing.onChange(moveMotionKey(active.origin, active.frame, q.x - active.start.x, q.y - active.start.y)); }}
          onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
          onKeyDown={e => { const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[e.key]; if (!d) return; e.preventDefault(); e.stopPropagation(); const step = e.shiftKey ? 10 : 1; nudge(d[0] * step, d[1] * step); }}
          onKeyUp={e => { if (e.key.startsWith('Arrow')) { e.stopPropagation(); editing.onEnd(); } }} />)}
      </g>
    </svg>
  </div>;
}
