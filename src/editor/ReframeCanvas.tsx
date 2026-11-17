import { useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { DocumentPreview } from './DocumentRenderer';
import type { CompositionDocument } from './document';

type ReframeCanvasProps = {
  composition: CompositionDocument;
  frame: number;
  guideCenter: { x: number; y: number };
  motionBounds: { left: number; top: number; right: number; bottom: number };
  onOriginChange: (x: number, y: number) => void;
  onOriginChangeEnd: () => void;
};

export const ReframeCanvas = ({ composition, frame, guideCenter, motionBounds, onOriginChange, onOriginChangeEnd }: ReframeCanvasProps) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number; scale: number } | null>(null);
  const [lockedWorld, setLockedWorld] = useState<{ minX: number; minY: number; maxX: number; maxY: number; width: number; height: number } | null>(null);
  const [snapped, setSnapped] = useState({ x: false, y: false });
  const calculatedWorld = useMemo(() => {
    const contextX = Math.max(90, composition.width * 0.2);
    const contextY = Math.max(90, composition.height * 0.2);
    const contentPadding = Math.max(50, Math.min(composition.width, composition.height) * 0.06);
    const left = Math.min(composition.frameOriginX - contextX, motionBounds.left - contentPadding);
    const top = Math.min(composition.frameOriginY - contextY, motionBounds.top - contentPadding);
    const right = Math.max(composition.frameOriginX + composition.width + contextX, motionBounds.right + contentPadding);
    const bottom = Math.max(composition.frameOriginY + composition.height + contextY, motionBounds.bottom + contentPadding);
    return {
      minX: left,
      minY: top,
      maxX: right,
      maxY: bottom,
      width: right - left,
      height: bottom - top,
    };
  }, [composition, motionBounds]);
  const world = lockedWorld ?? calculatedWorld;

  const previewComposition = useMemo(() => ({
    ...composition,
    width: world.width,
    height: world.height,
    frameOriginX: world.minX,
    frameOriginY: world.minY,
    background: 'transparent',
  }), [composition, world]);

  const startDrag = (event: PointerEvent<SVGRectElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const svg = svgRef.current;
    if (!svg) return;
    const bounds = svg.getBoundingClientRect();
    const scale = Math.min(bounds.width / world.width, bounds.height / world.height);
    svg.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: composition.frameOriginX,
      originY: composition.frameOriginY,
      scale: Math.max(0.0001, scale),
    };
    setLockedWorld(world);
  };

  const moveDrag = (event: PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const rawX = drag.originX + (event.clientX - drag.startX) / drag.scale;
    const rawY = drag.originY + (event.clientY - drag.startY) / drag.scale;
    const targetX = guideCenter.x - composition.width / 2;
    const targetY = guideCenter.y - composition.height / 2;
    const snapThreshold = 9 / drag.scale;
    const snapX = Math.abs(rawX - targetX) <= snapThreshold;
    const snapY = Math.abs(rawY - targetY) <= snapThreshold;
    setSnapped({ x: snapX, y: snapY });
    onOriginChange(
      Math.round(snapX ? targetX : rawX),
      Math.round(snapY ? targetY : rawY),
    );
  };

  const finishDrag = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setLockedWorld(null);
    setSnapped({ x: false, y: false });
    onOriginChangeEnd();
  };

  const outsidePath = `M ${world.minX} ${world.minY} H ${world.maxX} V ${world.maxY} H ${world.minX} Z M ${composition.frameOriginX} ${composition.frameOriginY} H ${composition.frameOriginX + composition.width} V ${composition.frameOriginY + composition.height} H ${composition.frameOriginX} Z`;

  return (
    <svg
      ref={svgRef}
      className="reframe-canvas"
      viewBox={`${world.minX} ${world.minY} ${world.width} ${world.height}`}
      preserveAspectRatio="xMidYMid meet"
      onPointerMove={moveDrag}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onLostPointerCapture={finishDrag}
      aria-label="Reframe canvas"
    >
      <rect x={composition.frameOriginX} y={composition.frameOriginY} width={composition.width} height={composition.height} fill={composition.background} />
      <foreignObject x={world.minX} y={world.minY} width={world.width} height={world.height}>
        <div style={{ position: 'relative', width: world.width, height: world.height }}>
          <DocumentPreview composition={previewComposition} frame={frame} />
        </div>
      </foreignObject>
      <path d={outsidePath} className="reframe-dim" fillRule="evenodd" />
      <line x1={guideCenter.x} y1={world.minY} x2={guideCenter.x} y2={world.maxY} className={`reframe-content-guide ${snapped.x ? 'is-active' : ''}`} />
      <line x1={world.minX} y1={guideCenter.y} x2={world.maxX} y2={guideCenter.y} className={`reframe-content-guide ${snapped.y ? 'is-active' : ''}`} />
      <circle cx={guideCenter.x} cy={guideCenter.y} r={8} className={`reframe-guide-center ${snapped.x || snapped.y ? 'is-active' : ''}`} />
      <line x1={composition.frameOriginX + composition.width / 2} y1={composition.frameOriginY} x2={composition.frameOriginX + composition.width / 2} y2={composition.frameOriginY + composition.height} className="reframe-frame-axis" />
      <line x1={composition.frameOriginX} y1={composition.frameOriginY + composition.height / 2} x2={composition.frameOriginX + composition.width} y2={composition.frameOriginY + composition.height / 2} className="reframe-frame-axis" />
      <rect
        x={composition.frameOriginX}
        y={composition.frameOriginY}
        width={composition.width}
        height={composition.height}
        className="reframe-output-frame"
        onPointerDown={startDrag}
      />
      <text x={composition.frameOriginX + 18} y={composition.frameOriginY + 32} className="reframe-label">OUTPUT FRAME · DRAG TO REPOSITION</text>
      <text x={guideCenter.x + 14} y={guideCenter.y - 14} className="reframe-guide-label">VISUAL CENTRE</text>
    </svg>
  );
};
