import { useState } from 'react';
import type { PolygonPoint } from './document';
import { PolygonPointEditor, type PolygonEditing } from './PolygonPointEditor';

export function FocusedPolygonEditor({ points, editing, onDone }: { points: PolygonPoint[]; editing: PolygonEditing; onDone: () => void }) {
  const fit = () => {
    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    const left = Math.min(...xs), top = Math.min(...ys), width = Math.max(...xs) - left, height = Math.max(...ys) - top;
    const padding = Math.max(4, Math.max(width, height) * .2);
    return `${left-padding} ${top-padding} ${Math.max(1,width)+padding*2} ${Math.max(1,height)+padding*2}`;
  };
  const [bounds, setBounds] = useState(fit);
  return <div className="focused-polygon" onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onDone(); } }}>
    <div className="geometry-mode-actions"><span>Polygon points · local coordinates</span><button onClick={() => setBounds(fit())}>Focus</button><button onClick={onDone}>Done · Esc</button></div>
    <svg viewBox={bounds} aria-label="Focused polygon geometry" preserveAspectRatio="xMidYMid meet">
      <polygon points={points.map(p => `${p.x},${p.y}`).join(' ')} fill="#63e6d715" stroke="#63e6d7" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      <PolygonPointEditor points={points} editing={editing} />
    </svg>
  </div>;
}
