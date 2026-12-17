import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { Player, type PlayerRef } from '@remotion/player';
import { AbsoluteFill, Img, useCurrentFrame, useRemotionEnvironment } from 'remotion';
import type { CompositionDocument, CompositionElement } from './document';
import { getElement, resolveElementPosition, resolveProperty, stackedChildElements, resolvedPerspective, perspectiveHomography, makePerspective, makeBase, isPerspectiveProperty, isMaskProperty, EFFECT_SURFACE_DIMENSION, EFFECT_SURFACE_PIXELS, EFFECT_FRAME_BYTES } from './document';
import { elementAncestry } from './editorViewModel';
import { ProjectiveSurface } from './ProjectiveSurface';
import { AnimatedText } from './AnimatedText';
import { AlignedText } from './AlignedText';
import { textAtFrame } from './document';
import { usePreviewRecovery } from './usePreviewRecovery';
import { assertPerspectiveFrameResources } from './perspectiveRaster';
import { resolveImageSource } from './imageSource';
import { Video } from './Video';
import { CompositionAudio } from './CompositionAudio';
import { PolygonPointEditor, type PolygonEditing } from './PolygonPointEditor';
import { shapeImageSource } from '../shared/documentAssets';
import { usePreviewImages } from './usePreviewImages';
import { maskImageForElement, assertRadialFrameResources } from './mask';
import { effectFilter } from './effects';
import {
  colourHasVisibleAlpha,
  resolveRevealProgress,
  resolvePathPaintEligibility,
  resolveShapePaintEligibility,
  resolveVisibilityStep,
  ROOT_VISIBILITY,
  type EffectiveVisibility,
} from './visibility';

export type DocumentRendererProps = {
  composition: CompositionDocument;
  selectedIds?: string[];
  highlightedId?: string | null;
  interactive?: boolean;
  onSelectElement?: (id: string, additive: boolean) => void;
  polygonEditing?: PolygonEditing;
  hitTestingOnly?: boolean;
  feedbackOnly?: boolean;
  audio?: boolean;
  auditionId?: string | null;
};

export type DocumentFrameRendererProps = DocumentRendererProps & { frame: number; loadAwareImages?: boolean };

const EffectsResourceBoundary = ({ children, composition, frame }: { children: React.ReactNode; composition: CompositionDocument; frame: number }) => {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    const rootRect = node.getBoundingClientRect(), scale = rootRect.width / composition.width;
    if (!Number.isFinite(scale) || scale <= 0) return;
    if (composition.width > EFFECT_SURFACE_DIMENSION || composition.height > EFFECT_SURFACE_DIMENSION || composition.width * composition.height > EFFECT_SURFACE_PIXELS) throw new Error('Completed-layer surface exceeds 4096px / 16777216 pixels.');
    let bytes = assertRadialFrameResources(composition, frame);
    for (const target of node.querySelectorAll<HTMLElement>('*')) {
      const filter = getComputedStyle(target).filter;
      if (!filter || filter === 'none') {
        if (target.style.mixBlendMode && target.style.mixBlendMode !== 'normal' || target.hasAttribute('data-eddy-blend-group')) bytes += composition.width * composition.height * 4;
        continue;
      }
      const bounds = [target, ...target.querySelectorAll('*')].map(child => child.getBoundingClientRect());
      const padding = [...filter.matchAll(/blur\(([\d.]+)px\)/g)].reduce((sum, match) => sum + Number(match[1]) * 3, 0);
      const width = Math.ceil((Math.max(...bounds.map(rect => rect.right)) - Math.min(...bounds.map(rect => rect.left))) / scale + padding * 2);
      const height = Math.ceil((Math.max(...bounds.map(rect => rect.bottom)) - Math.min(...bounds.map(rect => rect.top))) / scale + padding * 2);
      if (width > EFFECT_SURFACE_DIMENSION || height > EFFECT_SURFACE_DIMENSION || width * height > EFFECT_SURFACE_PIXELS) throw new Error('Effects surface exceeds 4096px / 16777216 pixels. Reduce bounds, scale or blur.');
      bytes += width * height * 8;
    }
    if (bytes > EFFECT_FRAME_BYTES) throw new Error('Effects estimated frame allocation exceeds 256 MiB. Reduce nested effects or bounds.');
  }, [composition, frame]);
  return <div ref={root} data-structured-effects style={{ position: 'absolute', width: composition.width, height: composition.height }}>{children}</div>;
};

// Keep preview failures local and recoverable. Exports retain Remotion's fatal
// error handling so missing media can never produce a successful empty export.
const PreviewImage = (props: React.ComponentProps<typeof Img>) => {
  const { isPlayer } = useRemotionEnvironment();
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const fail = useCallback(() => setFailed(true), []);
  const onImageFrame = useCallback<NonNullable<React.ComponentProps<typeof Img>['onImageFrame']>>(image => {
    setLoaded(true); props.onImageFrame?.(image);
  }, [props.onImageFrame]);
  useEffect(() => {
    if (!isPlayer || loaded || failed) return;
    const timer = setTimeout(() => setFailed(true), 15_000);
    return () => clearTimeout(timer);
  }, [isPlayer, loaded, failed, attempt]);
  if (isPlayer && failed) return <div role="alert" data-media-error="Image could not load. Retry or replace this image." style={{ ...props.style, pointerEvents: 'auto', color: '#fff', background: '#171b24' }}>
    Image could not load. <button type="button" onClick={event => { event.stopPropagation(); setLoaded(false); setFailed(false); setAttempt(value => value + 1); }}>Retry image</button>
  </div>;
  return <Img {...props} key={attempt} onError={isPlayer ? fail : undefined}
    onImageFrame={isPlayer ? onImageFrame : props.onImageFrame} />;
};

const parseHex = (value: string) => {
  const normalized = value.trim().replace(/^#/, '');
  const expanded = normalized.length === 3 ? normalized.split('').map((character) => character + character).join('') : normalized;
  if (!/^[0-9a-f]{6}$/i.test(expanded)) return null;
  return {
    r: Number.parseInt(expanded.slice(0, 2), 16),
    g: Number.parseInt(expanded.slice(2, 4), 16),
    b: Number.parseInt(expanded.slice(4, 6), 16),
  };
};

const mixColour = (from: string, to: string | undefined, progress: number) => {
  if (!to || progress <= 0) return from;
  if (progress >= 1) return to;
  const start = parseHex(from);
  const end = parseHex(to);
  if (!start || !end) return progress < 0.5 ? from : to;
  const channel = (a: number, b: number) => Math.round(a + (b - a) * progress);
  return `rgb(${channel(start.r, end.r)}, ${channel(start.g, end.g)}, ${channel(start.b, end.b)})`;
};

// SVG's default miter limit is 4; square caps can extend diagonally by sqrt(2).
const strokePaintPadding = (width: number, join = 'round', cap = 'round') =>
  Math.ceil(Math.max(0, width) / 2 * Math.max(join === 'miter' ? 4 : 1, cap === 'square' ? Math.SQRT2 : 1));

const ElementNode = ({
  composition,
  element,
  frame: requestedFrame,
  selectedIds = [],
  highlightedId,
  interactive = false,
  onSelectElement,
  polygonEditing,
  inheritedVisibility = ROOT_VISIBILITY,
  usePerspective,
  blendScene,
  loadAwareImages,
  hitTestingOnly = false,
  feedbackOnly = false,
  highlightedPath,
  feedbackPath,
}: DocumentRendererProps & { element: CompositionElement; frame: number; inheritedVisibility?: EffectiveVisibility; usePerspective: boolean; blendScene: boolean; loadAwareImages: boolean; highlightedPath?: ReadonlySet<string>; feedbackPath?: ReadonlySet<string> }) => {
  const { isPlayer } = useRemotionEnvironment();
  const containsVideo = useMemo(() => element.kind === 'video' || element.kind === 'group' && composition.elements.some(candidate => candidate.kind === 'video' && elementAncestry(composition, candidate).some(ancestor => ancestor.id === element.id)), [composition, element.id, element.kind]);
  // Keep the incoming decoder mounted before the cut, including through timed parents.
  const previewMedia = isPlayer && !hitTestingOnly && !feedbackOnly && containsVideo && element.visible && inheritedVisibility.visible && requestedFrame >= element.inFrame-composition.fps && requestedFrame < element.outFrame;
  const premounting = previewMedia && requestedFrame < element.inFrame;
  const frame = premounting ? element.inFrame : requestedFrame;
  const visibility = resolveVisibilityStep(element, frame, inheritedVisibility);
  const value = (property: Parameters<typeof resolveProperty>[1]) => resolveProperty(element, property, frame);
  const width = value('width');
  const height = value('height');
  const perspective = useMemo(() => resolvedPerspective(element,frame),[element,frame]);
  // Moving an object does not change its local mask. Rebuild only for mask
  // animation, edits, dimensions or visibility changes, not every playback tick.
  const maskFrame = element.mask && element.tracks.some(track => isMaskProperty(track.property)) ? frame : 0;
  const maskImage = useMemo(() => visibility.visible && !feedbackOnly ? maskImageForElement(element, maskFrame, width, height) : undefined, [element, maskFrame, width, height, visibility.visible, feedbackOnly]);
  if (!visibility.visible && !highlightedPath?.has(element.id) && !previewMedia) return null;
  const maskData = { 'data-eddy-radial-mask': element.mask?.type === 'radial' ? '' : undefined };
  const position = resolveElementPosition(composition, element, frame);
  const scaleX = value('scaleX');
  const scaleY = value('scaleY');
  const rotation = value('rotation');
  const rotationX = value('rotationX');
  const rotationY = value('rotationY');
  const skewX = value('skewX');
  const skewY = value('skewY');
  const opacity = value('opacity');
  const colourMix = value('colorMix');
  const glow = value('glow');
  const blur = value('blur');
  const reveal = Math.max(0, Math.min(1, value('reveal')));
  // Reveal is an authored entrance gesture, not a crop. Keeping the whole
  // object intact makes intermediate frames readable in both the canvas and
  // transition preview while opacity, lift, scale and focus settle together.
  const revealProgress = resolveRevealProgress(reveal);
  const revealOffset = (1 - revealProgress) * Math.min(24, Math.max(8, height * 0.18));
  const revealScale = 0.97 + revealProgress * 0.03;
  const effectiveBlur = Math.max(blur, (1 - revealProgress) * 6);
  const canReceivePointer = interactive && !element.locked && element.kind !== 'group';
  const isSelected = selectedIds.includes(element.id);
  const isHighlighted = highlightedId === element.id;
  const outlineWidth = Math.max(isHighlighted ? 2 : 1, (isHighlighted ? 5 : 2) / Math.max(Math.abs(scaleX), Math.abs(scaleY), 0.001));
  const RenderImage = loadAwareImages ? PreviewImage : 'img';
  const glowColour = element.shapeAppearance?.glowColor
    ?? element.textAppearance?.glowColor
    ?? element.imageAppearance?.glowColor
    ?? element.pathAppearance?.glowColor
    ?? element.geometryAppearance?.glowColor
    ?? '#63e6d7';
  const filters = [
    effectiveBlur > 0.01 ? `blur(${effectiveBlur}px)` : '',
    glow > 0.01 ? `drop-shadow(0 0 ${glow}px ${glowColour})` : '',
    effectFilter(element, frame),
    isHighlighted ? 'drop-shadow(0 0 20px #fff176) drop-shadow(0 0 36px #63e6d7)' : '',
  ].filter(Boolean).join(' ');
  // Text children are separately composited layers that the browser snaps to whole device pixels one by one.
  // Compositing an animated group (moving, scaling, rotating or fading) keeps them in step with sibling shapes when it
  // changes by less than a pixel per frame.
  const movingGroup = element.kind === 'group' && element.tracks.some(track => track.segments.length > 0);
  const common: CSSProperties = {
    visibility: premounting ? 'hidden' : undefined,
    position: 'absolute',
    left: position.x,
    top: position.y,
    willChange: movingGroup ? 'transform' : undefined,
    width,
    height,
    opacity: opacity * revealProgress,
    mixBlendMode: element.blendMode === 'normal' ? undefined : element.blendMode,
    // Keep 2D paint out of the browser's 3D raster path; retain authored perspective.
    transform: rotation !== 0 || rotationX !== 0 || rotationY !== 0 || skewX !== 0 || skewY !== 0 || scaleX !== 1 || scaleY !== 1 || reveal < 0.999
      ? `${usePerspective ? 'perspective(1400px) ' : ''}translateY(${revealOffset}px) ${usePerspective ? `rotateX(${rotationX}deg) rotateY(${rotationY}deg) ` : ''}rotateZ(${rotation}deg) skew(${skewX}deg, ${skewY}deg) scale(${scaleX * revealScale}, ${scaleY * revealScale})`
      : undefined,
    transformOrigin: '50% 50%',
    transformStyle: usePerspective ? 'preserve-3d' : 'flat',
    // Text, video and masks retain composited coverage for native raster and seek parity.
    backfaceVisibility: usePerspective || element.kind === 'text' || element.kind === 'video' || maskImage ? 'hidden' : undefined,
    boxSizing: 'border-box',
    // Groups are containment only. They should let their visible children win
    // hit testing rather than behaving like transparent full-canvas overlays.
    pointerEvents: 'none',
    cursor: 'default',
    outline: isHighlighted
      ? `${outlineWidth}px solid #fff176`
      : isSelected ? `${outlineWidth}px solid #63e6d7` : undefined,
    outlineOffset: isHighlighted || isSelected ? 5 : undefined,
    filter: filters || undefined,
    maskImage,
    WebkitMaskImage: maskImage,
    maskRepeat: maskImage ? 'no-repeat' : undefined,
    WebkitMaskRepeat: maskImage ? 'no-repeat' : undefined,
    maskSize: maskImage ? '100% 100%' : undefined,
    WebkitMaskSize: maskImage ? '100% 100%' : undefined,
    zIndex: element.zIndex,
    isolation: element.kind === 'group' && (element.parentId === null || blendScene) ? 'isolate' : undefined,
  };

  const select = (event: MouseEvent<Element>) => {
    if (!interactive || element.locked) return;
    event.stopPropagation();
    onSelectElement?.(element.id, event.shiftKey || event.metaKey || event.ctrlKey);
  };

  if (element.kind === 'audio') return null;
  if (feedbackOnly) {
    const children = element.kind === 'group' ? stackedChildElements(composition, element.id).filter(child => feedbackPath?.has(child.id)).map(child => (
      <ElementNode key={child.id} composition={composition} element={child} frame={frame} selectedIds={selectedIds}
        highlightedId={highlightedId} inheritedVisibility={visibility} usePerspective={usePerspective} blendScene={blendScene}
        loadAwareImages={false} feedbackOnly highlightedPath={highlightedPath} feedbackPath={feedbackPath} />
    )) : null;
    const outline = <div data-preview-feedback-id={isSelected || isHighlighted ? element.id : undefined}
      className={isHighlighted ? 'is-preview-highlighted' : undefined}
      style={{ position: 'absolute', inset: 0, outline: common.outline, outlineOffset: -outlineWidth }} />;
    let transform: string | undefined;
    if (perspective?.enabled) {
      const [a,b,c,d,e,f,g,h,i] = perspectiveHomography(width, height, perspective);
      transform = `matrix3d(${[a,d,0,g,b,e,0,h,0,0,1,0,c,f,0,i].join(',')})`;
    }
    return <div style={{ ...common, opacity: 1, filter: undefined, outline: undefined, maskImage: undefined, WebkitMaskImage: undefined, mixBlendMode: undefined }}>
      <div style={{ position: 'absolute', width, height, transformOrigin: '0 0', transform }}>{children}{outline}</div>
    </div>;
  }
  if (perspective?.enabled) {
    const spatial=['x','y','scaleX','scaleY','rotation','rotationX','rotationY','skewX','skewY','opacity','reveal','pathProgress','blur'];
    const local={...element,perspective:undefined,blendMode:undefined,motionPathId:undefined,parentId:null,
      base:{...element.base,x:0,y:0,scaleX:1,scaleY:1,rotation:0,rotationX:0,rotationY:0,skewX:0,skewY:0,opacity:1,reveal:1,blur:effectiveBlur},
      tracks:element.tracks.filter(track=>!spatial.includes(track.property)&&!isPerspectiveProperty(track.property))};
    if(hitTestingOnly) {
      const [a,b,c,d,e,f,g,h,i]=perspectiveHomography(width,height,perspective);
      return <div style={{...common,filter:undefined,maskImage:undefined,WebkitMaskImage:undefined}}><div style={{position:'absolute',width,height,transformOrigin:'0 0',transform:`matrix3d(${[a,d,0,g,b,e,0,h,0,0,1,0,c,f,0,i].join(',')})`}}>
        <ElementNode composition={composition} element={local} frame={frame} usePerspective={false} blendScene={blendScene} loadAwareImages={false} hitTestingOnly interactive={interactive} onSelectElement={onSelectElement} selectedIds={selectedIds}/>
      </div></div>;
    }
    return <ProjectiveSurface composition={composition} element={element} frame={frame} width={width} height={height} perspective={perspective}
      style={{...common,filter:undefined,maskImage:undefined,WebkitMaskImage:undefined,pointerEvents:interactive&&!element.locked?'auto':'none'}} onSelect={select}>
      <ElementNode composition={composition} element={local} frame={frame} usePerspective={false} blendScene={blendScene} loadAwareImages={false} />
    </ProjectiveSurface>;
  }
  if (element.kind === 'group') {
    return (
      <div data-composition-id={element.id} data-eddy-blend-group={blendScene ? '' : undefined} className={isHighlighted ? 'is-preview-highlighted' : undefined} style={common} onClick={select}>
        {stackedChildElements(composition, element.id).map((child) => (
          <ElementNode
            key={child.id}
            composition={composition}
            element={child}
            frame={frame}
            selectedIds={selectedIds}
            highlightedId={highlightedId}
            interactive={interactive}
            onSelectElement={onSelectElement}
            polygonEditing={polygonEditing}
            inheritedVisibility={previewMedia ? {...visibility, active: true, visible: true} : visibility}
            usePerspective={usePerspective}
            blendScene={blendScene}
            loadAwareImages={loadAwareImages}
            hitTestingOnly={hitTestingOnly}
          />
        ))}
      </div>
    );
  }

  if (element.kind === 'shape') {
    const appearance = element.shapeAppearance;
    const fill = mixColour(appearance?.fill ?? 'transparent', appearance?.fillTo, colourMix);
    // The web MP4 rasterizer paints gradients but not CSS URL backgrounds.
    // Preserve the authored full-box image fill as a load-aware image child.
    const imageFill = shapeImageSource(fill);
    const borderColour = mixColour(appearance?.borderColor ?? 'transparent', appearance?.borderColorTo, colourMix);
    const paint = resolveShapePaintEligibility(fill, borderColour, appearance?.borderWidth ?? 0);
    const hasFill = paint.fill;
    const hasBorder = paint.border;
    const pointerStyle: CSSProperties = {
      pointerEvents: canReceivePointer && (hasFill || hasBorder) ? 'auto' : 'none',
      cursor: canReceivePointer && (hasFill || hasBorder) ? 'pointer' : 'default',
    };
    if (appearance?.ellipse) {
      const padding = hasBorder ? strokePaintPadding(appearance.borderWidth) : 0;
      // Integer SVG paint bounds avoid replaced-element pixel snapping at fractional primitive origins.
      const left=Math.floor(position.x-padding)-position.x,top=Math.floor(position.y-padding)-position.y;
      const paintWidth=Math.ceil(width+padding-left),paintHeight=Math.ceil(height+padding-top);
      return <div {...maskData} style={common} data-composition-id={canReceivePointer && (hasFill || hasBorder) ? element.id : undefined}>
        <svg data-eddy-vector viewBox={`${left} ${top} ${paintWidth} ${paintHeight}`} width={paintWidth} height={paintHeight} style={{display:'block',marginLeft:left,marginTop:top,overflow:'visible',pointerEvents:'none'}}>
          <ellipse cx={width/2} cy={height/2} rx={width/2} ry={height/2} fill={fill} stroke={borderColour} strokeWidth={appearance.borderWidth} onClick={select} style={pointerStyle}/>
        </svg>
      </div>;
    }
    return (
      <div
        {...maskData}
        data-composition-id={canReceivePointer && (hasFill || hasBorder) ? element.id : undefined}
        className={isHighlighted ? 'is-preview-highlighted' : undefined}
        style={{
          ...common,
          ...pointerStyle,
          background: imageFill ? undefined : fill,
          border: appearance?.borderWidth ? `${appearance.borderWidth}px solid ${borderColour}` : undefined,
          borderRadius: appearance?.radius,
          clipPath: appearance?.clipPath,
          WebkitClipPath: appearance?.clipPath,
        }}
        onClick={select}
      >
        {imageFill && <RenderImage key={imageFill} src={resolveImageSource(imageFill)} {...(loadAwareImages ? { pauseWhenLoading: true } : {})} style={{ display: 'block', width: '100%', height: '100%', pointerEvents: 'none' }} />}
      </div>
    );
  }

  if (element.kind === 'polygon' || element.kind === 'filled-path') {
    const appearance = element.geometryAppearance;
    if (!appearance) return null;
    const fill = mixColour(appearance.fill, appearance.fillTo, colourMix);
    const stroke = mixColour(appearance.stroke, appearance.strokeTo, colourMix);
    const paint = resolveShapePaintEligibility(fill, stroke, appearance.strokeWidth);
    const padding = paint.border ? strokePaintPadding(appearance.strokeWidth, appearance.lineJoin, appearance.lineCap) : 0;
    const pointerEvents: CSSProperties['pointerEvents'] = canReceivePointer && (paint.fill || paint.border)
      ? paint.fill ? 'visiblePainted' : 'visibleStroke'
      : 'none';
    const geometryProps = {
      fill,
      stroke,
      strokeWidth: appearance.strokeWidth,
      strokeLinejoin: appearance.lineJoin,
      strokeLinecap: appearance.lineCap,
      vectorEffect: 'non-scaling-stroke' as const,
      style: { pointerEvents, cursor: pointerEvents === 'none' ? 'default' : 'pointer' },
      onClick: select,
    };
    const pathData = element.segments?.map((segment) => {
      if (segment.type === 'move') return `M ${segment.x} ${segment.y}`;
      if (segment.type === 'line') return `L ${segment.x} ${segment.y}`;
      if (segment.type === 'cubic') return `C ${segment.c1x} ${segment.c1y}, ${segment.c2x} ${segment.c2y}, ${segment.x} ${segment.y}`;
      return 'Z';
    }).join(' ');
    return (
      // Keep scene positioning outside the SVG. During MP4 rasterization an
      // absolutely positioned SVG retains its left/top inside the serialized
      // image, shifting its geometry out of the image's own viewport.
      <div
        {...maskData}
        data-composition-id={canReceivePointer && (paint.fill || paint.border) ? element.id : undefined}
        className={isHighlighted ? 'is-preview-highlighted' : undefined}
        style={common}
      >
        <svg data-eddy-vector={rotation!==0 || skewX!==0 || skewY!==0 || scaleX!==1 || scaleY!==1 ? true : undefined}
          viewBox={`${-padding} ${-padding} ${Math.max(0.01, width) + padding * 2} ${Math.max(0.01, height) + padding * 2}`}
          preserveAspectRatio="none"
          width={Math.max(0.01, width) + padding * 2}
          height={Math.max(0.01, height) + padding * 2}
          style={{ display: 'block', marginLeft: -padding, marginTop: -padding, overflow: 'visible', pointerEvents: 'none' }}
        >
          {element.kind === 'polygon'
            ? <polygon fillRule={element.fillRule ?? 'nonzero'} points={element.points?.map((point) => `${point.x},${point.y}`).join(' ')} {...geometryProps} />
            : <path d={pathData} fillRule={element.fillRule ?? 'nonzero'} {...geometryProps} />}
          {interactive && !element.locked && element.kind === 'polygon' && polygonEditing?.elementId === element.id
            && <PolygonPointEditor points={element.points ?? []} editing={polygonEditing} />}
        </svg>
      </div>
    );
  }

  if (element.kind === 'path') {
    const appearance = element.pathAppearance;
    const path = composition.paths?.find((item) => item.id === element.motionPathId);
    if (!appearance || !path) return null;
    const d = `M ${path.start.x} ${path.start.y} C ${path.control1.x} ${path.control1.y}, ${path.control2.x} ${path.control2.y}, ${path.end.x} ${path.end.y}`;
    const progress = Math.max(0, Math.min(1, value('pathProgress')));
    const fill = appearance.fill;
    const stroke = mixColour(appearance.stroke, appearance.strokeTo, colourMix);
    const paint = resolvePathPaintEligibility(fill, stroke, appearance.strokeWidth, progress);
    const padding = paint.stroke ? strokePaintPadding(appearance.strokeWidth) : 0;
    const paddingX = padding * path.width / Math.max(0.01, width);
    const paddingY = padding * path.height / Math.max(0.01, height);
    const hasFill = paint.fill;
    const hasStroke = paint.stroke;
    return (
      <div
        className={isHighlighted ? 'is-preview-highlighted' : undefined}
        style={common}
        onClick={select}
      >
        <svg
          viewBox={`${-paddingX} ${-paddingY} ${path.width + paddingX * 2} ${path.height + paddingY * 2}`}
          preserveAspectRatio="none"
          width={Math.max(0.01, width) + padding * 2}
          height={Math.max(0.01, height) + padding * 2}
          style={{ display: 'block', marginLeft: -padding, marginTop: -padding, overflow: 'visible', pointerEvents: 'none' }}
        >
          <path
            data-composition-id={canReceivePointer && (hasFill || hasStroke) ? element.id : undefined}
            d={d}
            fill={fill}
            stroke={stroke}
            strokeWidth={appearance.strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
            pathLength={1}
            strokeDasharray={appearance.dash ? `${appearance.dash} ${appearance.dash}` : '1'}
            strokeDashoffset={appearance.dash ? 0 : 1 - progress}
            vectorEffect="non-scaling-stroke"
            style={{
              pointerEvents: canReceivePointer && (hasFill || hasStroke) ? hasFill ? 'visiblePainted' : 'visibleStroke' : 'none',
              cursor: canReceivePointer && (hasFill || hasStroke) ? 'pointer' : 'default',
            }}
          />
        </svg>
      </div>
    );
  }

  if (element.kind === 'video') {
    return <div data-composition-id={canReceivePointer ? element.id : undefined} style={{ ...common, pointerEvents: canReceivePointer ? 'auto' : 'none', overflow: 'hidden', borderRadius: element.videoAppearance?.radius ?? 0 }} onClick={select}>
      {!hitTestingOnly && <Video element={element} frame={frame} fps={composition.fps} style={{ display: 'block', width: '100%', height: '100%', objectFit: element.videoAppearance?.fit ?? 'contain' }} />}
    </div>;
  }
  if (element.kind === 'image') {
    const source = element.imageAppearance?.src ?? '';
    const resolvedSource = resolveImageSource(source);
    if (!resolvedSource) return null;
    return (
      <RenderImage
        {...maskData}
        key={element.imageAppearance?.src}
        data-composition-id={canReceivePointer && Boolean(resolvedSource) ? element.id : undefined}
        className={isHighlighted ? 'is-preview-highlighted' : undefined}
        src={resolvedSource}
        {...(loadAwareImages ? { pauseWhenLoading: true } : {})}
        style={{
          ...common,
          display: 'block',
          objectFit: element.imageAppearance?.fit ?? 'contain',
          borderRadius: element.imageAppearance?.radius ?? 0,
          pointerEvents: canReceivePointer && resolvedSource ? 'auto' : 'none',
          cursor: canReceivePointer && resolvedSource ? 'pointer' : 'default',
        }}
        onClick={select}
      />
    );
  }

  const appearance = element.textAppearance;
  const textColour = mixColour(appearance?.color ?? '#ffffff', appearance?.colorTo, colourMix);
  const hasTextPaint = Boolean(textAtFrame(element, frame)) && colourHasVisibleAlpha(textColour);
  const textContent = element.textAnimation?.enabled && !hitTestingOnly ? <AnimatedText element={element} frame={frame} width={width} height={height} fontSize={value('fontSize')} letterSpacing={value('letterSpacing')} /> : textAtFrame(element, frame);
  return (
    <div
      {...maskData}
      data-composition-id={canReceivePointer && hasTextPaint ? element.id : undefined}
      className={isHighlighted ? 'is-preview-highlighted' : undefined}
      style={{
        ...common,
        display: 'flex',
        alignItems: 'center',
        justifyContent: appearance?.textAlign === 'left' ? 'flex-start' : appearance?.textAlign === 'right' ? 'flex-end' : 'center',
        overflow: 'visible',
        color: textColour,
        fontFamily: appearance?.fontFamily,
        fontSize: value('fontSize'),
        fontWeight: appearance?.fontWeight,
        fontStyle: appearance?.italic ? 'italic' : 'normal',
        // Reveal must not change text metrics: tracking changes can reflow a
        // line even when the authored text box itself has not changed.
        letterSpacing: value('letterSpacing'),
        lineHeight: appearance?.lineHeight,
        textAlign: appearance?.textAlign,
        whiteSpace: 'pre-wrap',
        pointerEvents: canReceivePointer && hasTextPaint ? 'auto' : 'none',
        cursor: canReceivePointer && hasTextPaint ? 'pointer' : 'default',
      }}
      onClick={select}
    >
      {appearance?.alignment && appearance.alignment !== 'layout' && !hitTestingOnly ? <AlignedText element={element} frame={frame}>{textContent}</AlignedText> : textContent}
    </div>
  );
};

export const DocumentFrameRenderer = ({ composition, frame, selectedIds = [], highlightedId, interactive = false, onSelectElement, polygonEditing, loadAwareImages = true, hitTestingOnly = false, feedbackOnly = false }: DocumentFrameRendererProps) => {
  const { isPlayer } = useRemotionEnvironment();
  assertRadialFrameResources(composition, frame);
  assertPerspectiveFrameResources(composition,frame);
  const scene=useMemo<CompositionElement>(()=>{let id='__eddy_scene_surface';while(composition.elements.some(element=>element.id===id))id+='_';return{id,name:'Scene surface',kind:'group',parentId:null,visible:true,locked:false,inFrame:0,outFrame:composition.duration,base:makeBase({width:composition.width,height:composition.height}),tracks:[]};},[composition]);
  const rectangle=useMemo(()=>makePerspective(composition.width,composition.height),[composition.width,composition.height]);
  const highlightedPath = useMemo(() => {
    const target = feedbackOnly ? getElement(composition, highlightedId ?? undefined) : undefined;
    return target ? new Set(elementAncestry(composition, target).map(element => element.id)) : undefined;
  }, [composition, highlightedId, feedbackOnly]);
  const feedbackPath = useMemo(() => {
    if (!feedbackOnly) return undefined;
    const path = new Set(highlightedPath);
    for (const id of selectedIds) {
      const element = getElement(composition, id);
      if (element) elementAncestry(composition, element).forEach(ancestor => path.add(ancestor.id));
    }
    return path;
  }, [composition, selectedIds, feedbackOnly, highlightedPath]);
  // A standalone preview containing video needs the same timing/decode context
  // as playback. Images alone retain the lightweight static markup path.
  if (!loadAwareImages && !hitTestingOnly && !feedbackOnly && composition.elements.some(element => element.kind === 'video')) {
    return <DocumentPreview composition={composition} frame={frame} selectedIds={selectedIds} highlightedId={highlightedId} interactive={interactive} onSelectElement={onSelectElement} polygonEditing={polygonEditing} />;
  }
  // Perspective forces web-renderer to pre-rasterize even plain 2D scales into
  // WebGL textures, losing text detail. Keep the existing ancestor perspective
  // semantics whenever this frame contains authored X/Y rotation.
  const hasPerspective = (parentId: string | null, inherited: EffectiveVisibility): boolean =>
    stackedChildElements(composition, parentId).some(element => {
      const visibility = resolveVisibilityStep(element, frame, inherited);
      return (visibility.visible || highlightedPath?.has(element.id)) && (resolveProperty(element, 'rotationX', frame) !== 0
        || resolveProperty(element, 'rotationY', frame) !== 0
        || (element.kind === 'group' && hasPerspective(element.id, visibility)));
    });
  const usePerspective = hasPerspective(null, ROOT_VISIBILITY);
  const blendScene = composition.elements.some(element => element.blendMode && element.blendMode !== 'normal');
  const planeScene=composition.elements.some(element=>element.perspective?.enabled);
  const motionScene=composition.elements.some(element=>element.textAnimation?.enabled||element.textCues?.length||element.tracks.some(track=>track.segments.some(segment=>segment.easing)));
  const capturedScene = planeScene || motionScene && !isPlayer;
  const content = (
    <AbsoluteFill
      style={{ overflow: 'hidden', background: feedbackOnly ? undefined : composition.background, isolation: blendScene ? 'isolate' : undefined, pointerEvents: feedbackOnly ? 'none' : undefined, zIndex: feedbackOnly ? 1 : interactive || highlightedId || selectedIds.length ? 0 : undefined }}
      onClick={() => interactive && onSelectElement?.('', false)}
    >
      <div style={{ position: 'absolute', left: -composition.frameOriginX, top: -composition.frameOriginY, width: composition.width, height: composition.height, overflow: 'visible' }}>
        {stackedChildElements(composition, null).filter(element => !feedbackPath || feedbackPath.has(element.id)).map((element) => (
          <ElementNode
            key={element.id}
            composition={composition}
            element={element}
            frame={frame}
            selectedIds={feedbackOnly ? selectedIds : []}
            highlightedId={feedbackOnly ? highlightedId : undefined}
            interactive={interactive}
            onSelectElement={onSelectElement}
            polygonEditing={polygonEditing}
            usePerspective={usePerspective}
            blendScene={blendScene}
            loadAwareImages={loadAwareImages}
            hitTestingOnly={hitTestingOnly}
            feedbackOnly={feedbackOnly}
            highlightedPath={highlightedPath}
            feedbackPath={feedbackPath}
          />
        ))}
      </div>
    </AbsoluteFill>
  );
  if (feedbackOnly) return content;
  // Keep editor feedback independent of masks, opacity and captured scene pixels.
  const feedback = !hitTestingOnly && (selectedIds.length > 0 || highlightedId) && <DocumentFrameRenderer composition={composition} frame={frame} selectedIds={selectedIds} highlightedId={highlightedId} loadAwareImages={false} feedbackOnly />;
  const bounded=blendScene || composition.elements.some(element => element.perspective?.enabled || element.effects?.length || element.mask?.type === 'radial' && element.mask.enabled) ? <EffectsResourceBoundary composition={composition} frame={frame}>{content}</EffectsResourceBoundary> : content;
  // Live 2D motion uses native DOM paint. A full-scene async capture can take
  // longer than one playback frame and be cancelled forever by newer frames.
  // Keep completed-scene capture for stills/encoding and authored corner pins.
  if(capturedScene&&!hitTestingOnly) return <>
    {interactive&&<div style={{position:'absolute',inset:0,opacity:0}}><DocumentFrameRenderer composition={composition} frame={frame} selectedIds={selectedIds} highlightedId={highlightedId} interactive onSelectElement={onSelectElement} polygonEditing={polygonEditing} loadAwareImages={false} hitTestingOnly/></div>}
    <ProjectiveSurface composition={composition} element={scene} frame={frame} width={composition.width} height={composition.height} perspective={rectangle} passthrough style={{position:'absolute',width:composition.width,height:composition.height,pointerEvents:'none'}} onSelect={()=>{}}>{bounded}</ProjectiveSurface>
    {feedback}
  </>;
  return <>{bounded}{feedback}</>;
};

export const DocumentRenderer = (props: DocumentRendererProps) => {
  const frame = useCurrentFrame();
  const media = usePreviewImages(props.composition);
  if (!media.ready) return <AbsoluteFill data-media-loading role="status" style={{ display: 'grid', placeItems: 'center', background: '#171b24', color: '#fff' }}>Loading images…</AbsoluteFill>;
  return <><DocumentFrameRenderer {...props} composition={media.composition} frame={frame} loadAwareImages />
    {props.audio !== false && !props.hitTestingOnly && !props.feedbackOnly && <CompositionAudio composition={props.composition} auditionId={props.auditionId} />}</>;
};

/** Static inspection shares the Player's timing, image readiness and video decoder. */
export const DocumentPreview = ({ frame, composition, ...props }: DocumentFrameRendererProps) => {
  const player = useRef<PlayerRef>(null);
  const target = Math.max(0, Math.min(composition.duration - 1, frame));
  const recovery = usePreviewRecovery(player, composition, target);
  useEffect(() => { player.current?.pause(); player.current?.seekTo(target); }, [target, composition.id, recovery.generation]);
  return <Player key={recovery.generation} ref={player} component={DocumentRenderer} inputProps={{ ...props, composition, audio: false }}
    durationInFrames={composition.duration} compositionWidth={composition.width} compositionHeight={composition.height} fps={composition.fps}
    initialFrame={target} initiallyMuted controls={false} clickToPlay={false} doubleClickToFullscreen={false} spaceKeyToPlayOrPause={false}
    errorFallback={recovery.errorFallback}
    style={{ width: '100%', height: '100%' }} />;
};
