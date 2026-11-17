export const DOCUMENT_VERSION = 1;

export type ElementKind = 'group' | 'text' | 'shape' | 'polygon' | 'filled-path' | 'image' | 'video' | 'audio' | 'path';

export type BlendMode = 'normal' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten' | 'difference';
export const BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'difference'] as const satisfies readonly BlendMode[];
export const canBlendElement = (kind: ElementKind) => ['shape', 'polygon', 'filled-path', 'text', 'image', 'group'].includes(kind);
export type PerspectivePoint = { x: number; y: number };
export const perspectiveCorners = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'] as const;
export type PerspectiveCorner = typeof perspectiveCorners[number];
/** Source [0,width] × [0,height] maps to these target-local corners before ordinary transforms. */
export type ElementPerspective = { enabled: boolean } & Record<PerspectiveCorner, PerspectivePoint>;
export type PerspectiveProperty = 'perspectiveTopLeftX' | 'perspectiveTopLeftY' | 'perspectiveTopRightX' | 'perspectiveTopRightY' | 'perspectiveBottomRightX' | 'perspectiveBottomRightY' | 'perspectiveBottomLeftX' | 'perspectiveBottomLeftY';
export const perspectivePropertyFields = {perspectiveTopLeftX:['topLeft','x'],perspectiveTopLeftY:['topLeft','y'],perspectiveTopRightX:['topRight','x'],perspectiveTopRightY:['topRight','y'],perspectiveBottomRightX:['bottomRight','x'],perspectiveBottomRightY:['bottomRight','y'],perspectiveBottomLeftX:['bottomLeft','x'],perspectiveBottomLeftY:['bottomLeft','y']} as const satisfies Record<PerspectiveProperty,readonly [PerspectiveCorner,'x'|'y']>;
export const isPerspectiveProperty = (property: string): property is PerspectiveProperty => Object.hasOwn(perspectivePropertyFields, property);
export const canPerspectiveElement = (kind: ElementKind) => kind === 'image' || kind === 'group';
export const makePerspective = (width: number, height: number): ElementPerspective => ({ enabled: true, topLeft: {x:0,y:0}, topRight:{x:width,y:0}, bottomRight:{x:width,y:height}, bottomLeft:{x:0,y:height} });
export type Homography = [number,number,number,number,number,number,number,number,number];
export const PERSPECTIVE_EPSILON = 1e-8;
export function projectPoint(matrix: Homography, point: PerspectivePoint): PerspectivePoint {
  const [a,b,c,d,e,f,g,h,i] = matrix, w = g * point.x + h * point.y + i;
  if (!Number.isFinite(w) || Math.abs(w) < PERSPECTIVE_EPSILON) throw new Error('Perspective crosses its projective horizon.');
  const result = {x:(a*point.x+b*point.y+c)/w,y:(d*point.x+e*point.y+f)/w};
  if (![result.x,result.y].every(Number.isFinite)) throw new Error('Perspective coordinates must be finite.');
  return result;
}
export function inverseHomography([a,b,c,d,e,f,g,h,i]: Homography): Homography {
  const inverse: Homography = [e*i-f*h,c*h-b*i,b*f-c*e,f*g-d*i,a*i-c*g,c*d-a*f,d*h-e*g,b*g-a*h,a*e-b*d];
  const determinant = a * inverse[0] + b * inverse[3] + c * inverse[6];
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) throw new Error('Perspective homography is singular.');
  return inverse.map(value => value / determinant) as Homography;
}
/** Unit-square mapping, normalized around TL to avoid cancellation from large translations. */
export function perspectiveHomography(width: number, height: number, perspective: ElementPerspective): Homography {
  if (![width,height].every(value => Number.isFinite(value) && value > 0 && value <= EFFECT_SURFACE_DIMENSION)) throw new Error('Perspective source dimensions must be positive and at most 4096px.');
  if (!perspective || typeof perspective.enabled !== 'boolean' || Object.keys(perspective).some(key => !['enabled',...perspectiveCorners].includes(key))) throw new Error('Perspective requires enabled and four named corners only.');
  const points = perspectiveCorners.map(corner => perspective[corner]);
  if (points.some(point => !point || Object.keys(point).some(key => !['x','y'].includes(key)) || ![point.x,point.y].every(value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1_000_000))) throw new Error('Perspective corners require finite local x/y in [-1000000,1000000].');
  const span = Math.max(...points.map(p => p.x)) - Math.min(...points.map(p => p.x)), rise = Math.max(...points.map(p => p.y)) - Math.min(...points.map(p => p.y));
  if (Math.ceil(span) > EFFECT_SURFACE_DIMENSION || Math.ceil(rise) > EFFECT_SURFACE_DIMENSION || Math.ceil(span)*Math.ceil(rise) > EFFECT_SURFACE_PIXELS) throw new Error('Perspective output exceeds 4096px / 16777216 pixels.');
  const extent = Math.max(span,rise);
  if (extent < 1e-4) throw new Error('Perspective corners must enclose a nonzero convex quad.');
  const origin = points[0], normalized = points.map(p => ({x:(p.x-origin.x)/extent,y:(p.y-origin.y)/extent}));
  let orientation = 0;
  for (let j=0;j<4;j++) {
    const p=normalized[j],q=normalized[(j+1)%4],r=normalized[(j+2)%4];
    const cross=(q.x-p.x)*(r.y-q.y)-(q.y-p.y)*(r.x-q.x);
    if (Math.abs(cross) <= PERSPECTIVE_EPSILON || orientation && Math.sign(cross)!==orientation) throw new Error('Perspective requires distinct corners and a convex, nonintersecting quad; near-singular quads are rejected.');
    orientation=Math.sign(cross);
  }
  const [p0,p1,p2,p3]=normalized;
  const dx1=p1.x-p2.x,dx2=p3.x-p2.x,dx3=p0.x-p1.x+p2.x-p3.x;
  const dy1=p1.y-p2.y,dy2=p3.y-p2.y,dy3=p0.y-p1.y+p2.y-p3.y;
  const divisor=dx1*dy2-dx2*dy1;
  if (Math.abs(divisor)<PERSPECTIVE_EPSILON) throw new Error('Perspective quad is near singular.');
  const g=(dx3*dy2-dx2*dy3)/divisor,h=(dx1*dy3-dx3*dy1)/divisor;
  const weights=[1,1+g,1+g+h,1+h];
  if (Math.min(...weights) <= PERSPECTIVE_EPSILON * Math.max(...weights)) throw new Error('Perspective quad approaches a projective horizon.');
  const matrix: Homography = [(extent*(p1.x+g*p1.x)+origin.x*g)/width,(extent*(p3.x+h*p3.x)+origin.x*h)/height,origin.x,(extent*(p1.y+g*p1.y)+origin.y*g)/width,(extent*(p3.y+h*p3.y)+origin.y*h)/height,origin.y,g/width,h/height,1];
  inverseHomography(matrix);
  return matrix;
}
export type PlaneParameters = { yaw?: number; pitch?: number; roll?: number; distance?: number; scale?: number };
export function perspectiveFromPlane(width: number, height: number, {yaw=0,pitch=0,roll=0,distance=Math.max(width,height)*3,scale=1}: PlaneParameters = {}): ElementPerspective {
  if (![yaw,pitch,roll,distance,scale].every(Number.isFinite) || Math.abs(yaw)>=90 || Math.abs(pitch)>=90 || distance<=0 || scale<=0) throw new Error('Plane controls require finite yaw/pitch inside (-90,90), positive viewing distance and scale.');
  const [cy,sy,cp,sp,cr,sr]=[Math.cos(yaw*Math.PI/180),Math.sin(yaw*Math.PI/180),Math.cos(pitch*Math.PI/180),Math.sin(pitch*Math.PI/180),Math.cos(roll*Math.PI/180),Math.sin(roll*Math.PI/180)];
  const rectangle=makePerspective(width,height), result={enabled:true} as ElementPerspective;
  for (const corner of perspectiveCorners) {
    const x=(rectangle[corner].x-width/2)*scale,y=(rectangle[corner].y-height/2)*scale;
    const xx=x*cy, yy=y*cp+x*sy*sp, z=y*sp-x*sy*cp;
    if (distance-z <= Math.max(width,height)*1e-4) throw new Error('Plane viewing distance crosses the projected surface.');
    const factor=distance/(distance-z);
    result[corner]={x:width/2+(xx*cr-yy*sr)*factor,y:height/2+(xx*sr+yy*cr)*factor};
  }
  perspectiveHomography(width,height,result); return result;
}
export function validatePerspective(element: CompositionElement) {
  if (element.perspective === undefined) return;
  if (!canPerspectiveElement(element.kind)) throw new Error('Perspective supports Image and completed Group only.');
  perspectiveHomography(element.base.width,element.base.height,element.perspective);
}
export function resolvedPerspective(element:CompositionElement,frame:number):ElementPerspective|undefined {
  if(!element.perspective)return;
  const result=structuredClone(element.perspective);
  for(const property of Object.keys(perspectivePropertyFields) as PerspectiveProperty[]) {const [corner,axis]=perspectivePropertyFields[property];result[corner][axis]=resolveProperty(element,property,frame);}
  return result;
}
export const setPerspective = (document: CompositionDocument, id: string, perspective: ElementPerspective): CompositionDocument => updateElement(document,id,element => { const next={...element,perspective:structuredClone(perspective)};validatePerspective(next);return next; });
export const enablePerspective = (document: CompositionDocument, id: string, enabled=true) => { const element=getElement(document,id);if(!element)throw new Error('Perspective target not found.');return setPerspective(document,id,{...(element.perspective??makePerspective(element.base.width,element.base.height)),enabled}); };
export const resetPerspective = (document: CompositionDocument, id: string) => { const element=getElement(document,id);if(!element)throw new Error('Perspective target not found.');return updateElement(setPerspective(document,id,makePerspective(element.base.width,element.base.height)),id,e=>({...e,tracks:e.tracks.filter(track=>!isPerspectiveProperty(track.property))})); };
export const setPlanePerspective = (document: CompositionDocument, id: string, parameters: PlaneParameters) => { const element=getElement(document,id);if(!element)throw new Error('Perspective target not found.');return setPerspective(document,id,perspectiveFromPlane(element.base.width,element.base.height,parameters)); };
export function validateBlendMode(element: CompositionElement) {
  if (element.blendMode === undefined) return;
  if (!BLEND_MODES.includes(element.blendMode)) throw new Error('Unknown blend mode. Use normal, multiply, screen, overlay, darken, lighten or difference.');
  if (!canBlendElement(element.kind)) throw new Error('Blend modes support Shape, Polygon, FilledPath, Text, Image and Group; Video and open Path are deferred.');
}

export type BaseProperty =
  | 'x'
  | 'y'
  | 'width'
  | 'height'
  | 'scaleX'
  | 'scaleY'
  | 'rotation'
  | 'rotationX'
  | 'rotationY'
  | 'skewX'
  | 'skewY'
  | 'opacity'
  | 'fontSize'
  | 'letterSpacing'
  | 'pathProgress'
  | 'colorMix'
  | 'glow'
  | 'blur'
  | 'reveal';

export type MaskProperty = 'maskX' | 'maskY' | 'maskAngle' | 'maskExtent' | 'maskStrength' | 'maskRadiusX' | 'maskRadiusY' | 'maskSoftness';
export type EffectParameter = 'radius' | 'multiplier' | 'degrees';
export type EffectProperty = `effect:${string}:${EffectParameter}`;
export type AnimatableProperty = BaseProperty | MaskProperty | EffectProperty | PerspectiveProperty;

export type ElementEffect = { id: string; enabled: boolean } & (
  | { type: 'blur'; radius: number }
  | { type: 'brightness' | 'contrast' | 'saturation'; multiplier: number }
  | { type: 'hue-rotate'; degrees: number }
);
export type EffectType = ElementEffect['type'];
export const EFFECT_STACK_LIMIT = 8;
export const EFFECT_SURFACE_DIMENSION = 4096;
export const EFFECT_SURFACE_PIXELS = 16_777_216;
export const EFFECT_FRAME_BYTES = 268_435_456;
export const effectValue = (effect: ElementEffect) => 'radius' in effect ? effect.radius : 'multiplier' in effect ? effect.multiplier : effect.degrees;
export const effectMeta = {
  blur: { label: 'Blur', parameter: 'radius', neutral: 0, min: 0, max: 80, step: 0.5, unit: 'px' },
  brightness: { label: 'Brightness', parameter: 'multiplier', neutral: 1, min: 0, max: 4, step: 0.05, unit: '×' },
  contrast: { label: 'Contrast', parameter: 'multiplier', neutral: 1, min: 0, max: 4, step: 0.05, unit: '×' },
  saturation: { label: 'Saturation', parameter: 'multiplier', neutral: 1, min: 0, max: 4, step: 0.05, unit: '×' },
  'hue-rotate': { label: 'Hue Rotate', parameter: 'degrees', neutral: 0, min: -360, max: 360, step: 1, unit: '°' },
} as const;
export const canEffectElement = (kind: ElementKind) => ['shape', 'polygon', 'filled-path', 'text', 'image', 'group'].includes(kind);
export const effectProperty = (id: string, parameter: EffectParameter): EffectProperty => `effect:${id}:${parameter}`;
export const isEffectProperty = (property: string): property is EffectProperty => /^effect:[A-Za-z0-9_-]{1,100}:(radius|multiplier|degrees)$/.test(property);
export const effectForProperty = (element: CompositionElement, property: string) => {
  if (!isEffectProperty(property)) return undefined;
  const [, id, parameter] = property.split(':');
  return element.effects?.find(effect => effect.id === id && effectMeta[effect.type].parameter === parameter);
};
export const effectProperties = (element: CompositionElement) => (element.effects ?? []).map(effect => effectProperty(effect.id, effectMeta[effect.type].parameter));
export const makeEffect = (id: string, type: EffectType): ElementEffect => ({ id, type, enabled: true, [effectMeta[type].parameter]: effectMeta[type].neutral } as ElementEffect);
export function validateEffects(element: CompositionElement) {
  if (element.effects === undefined) return;
  if (!Array.isArray(element.effects) || element.effects.length > EFFECT_STACK_LIMIT) throw new Error('Effects must be an array of at most 8 records.');
  if (element.effects.length && !canEffectElement(element.kind)) throw new Error('Effects support Shape, Polygon, FilledPath, Text, Image and Group; Video and Path are deferred.');
  const ids = new Set<string>();
  for (const effect of element.effects) {
    if (!effect || typeof effect !== 'object' || !Object.hasOwn(effectMeta, effect.type)) throw new Error('Unknown or malformed effect type.');
    if (typeof effect.id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(effect.id) || ids.has(effect.id)) throw new Error('Effect IDs must be unique per element, 1–100 letters, digits, underscores or hyphens.');
    ids.add(effect.id);
    const meta = effectMeta[effect.type];
    if (typeof effect.enabled !== 'boolean' || Object.keys(effect).some(key => !['id', 'type', 'enabled', meta.parameter].includes(key))) throw new Error('Effect requires enabled and typed parameters only.');
    const value = effectValue(effect);
    if (typeof value !== 'number' || !Number.isFinite(value) || value < meta.min || value > meta.max) throw new Error(`${effect.type}.${meta.parameter} must be finite in [${meta.min}, ${meta.max}].`);
  }
}

/** Effect IDs are local to their target. Duplication clones records and tracks independently. */
export const cloneElementEffects = (element: CompositionElement) => ({
  ...element, effects: element.effects?.map(effect => ({ ...effect })),
  perspective: element.perspective ? structuredClone(element.perspective) : undefined,
  textAnimation: element.textAnimation ? structuredClone(element.textAnimation) : undefined,
  textCues: element.textCues?.map(cue => ({ ...cue })),
  tracks: element.tracks.map(track => ({ ...track, segments: track.segments.map(segment => ({ ...segment, curve: [...segment.curve] as Curve, easing: segment.easing ? { ...segment.easing } : undefined })) })),
});
export const addEffect = (document: CompositionDocument, elementId: string, effect: ElementEffect) => updateElement(document, elementId, element => {
  const next = { ...element, effects: [...(element.effects ?? []), { ...effect }] }; validateEffects(next); return next;
});
export const updateEffect = (document: CompositionDocument, elementId: string, effectId: string, updater: (effect: ElementEffect) => ElementEffect) => updateElement(document, elementId, element => {
  if (!element.effects?.some(effect => effect.id === effectId)) throw new Error('Effect ID not found.');
  const next = { ...element, effects: element.effects.map(effect => effect.id === effectId ? updater(effect) : effect) };
  if (next.effects.some((effect, index) => effect.id !== element.effects![index].id || effect.type !== element.effects![index].type)) throw new Error('Update parameters/enabled only; effect ID and type are stable.');
  validateEffects(next); return next;
});
export const reorderEffect = (document: CompositionDocument, elementId: string, effectId: string, index: number) => updateElement(document, elementId, element => {
  const effects = [...(element.effects ?? [])], from = effects.findIndex(effect => effect.id === effectId);
  if (from < 0 || !Number.isInteger(index) || index < 0 || index >= effects.length) throw new Error('Effect reorder requires an existing ID and valid destination index.');
  effects.splice(index, 0, effects.splice(from, 1)[0]); return { ...element, effects };
});
export const removeEffect = (document: CompositionDocument, elementId: string, effectId: string) => updateElement(document, elementId, element => ({
  ...element, effects: element.effects?.filter(effect => effect.id !== effectId),
  tracks: element.tracks.filter(track => !isEffectProperty(track.property) || track.property.split(':')[1] !== effectId),
}));

/** Linear alpha fade in element-local pixels; angle 0 points right, 90 points down. */
export type LinearMask = {
  type: 'linear';
  enabled: boolean;
  x: number;
  y: number;
  angle: number;
  extent: number;
  inverted: boolean;
  /** Amount removed at the transparent end: 0 leaves paint unchanged, 1 fully fades. */
  strength: number;
};
/** Ellipse in local pixels. Softness is the inward transition fraction [0,1]. */
export type RadialMask = {
  type: 'radial'; enabled: boolean; x: number; y: number; angle: number;
  radiusX: number; radiusY: number; softness: number; inverted: boolean; strength: number;
};
export type ElementMask = { type: 'none' } | LinearMask | RadialMask;

export const maskPropertyFields = { maskX: 'x', maskY: 'y', maskAngle: 'angle', maskExtent: 'extent', maskStrength: 'strength', maskRadiusX: 'radiusX', maskRadiusY: 'radiusY', maskSoftness: 'softness' } as const;
export const maskProperties = (element: CompositionElement): MaskProperty[] => Object.keys(maskPropertyFields).filter(property => element.mask && Object.hasOwn(element.mask, maskPropertyFields[property as MaskProperty])) as MaskProperty[];
export const isMaskProperty = (property: AnimatableProperty): property is MaskProperty => Object.hasOwn(maskPropertyFields, property);
export const canMaskElement = (kind: ElementKind) => ['shape', 'polygon', 'filled-path', 'image', 'text'].includes(kind);
export const makeLinearMask = (width = 100, height = 100): LinearMask => ({
  type: 'linear', enabled: true, x: 0, y: height / 2, angle: 0, extent: Math.max(0.01, width), inverted: false, strength: 1,
});
export const makeRadialMask = (width = 100, height = 100): RadialMask => ({
  type: 'radial', enabled: true, x: width / 2, y: height / 2, angle: 0,
  radiusX: Math.max(0.01, width / 2), radiusY: Math.max(0.01, height / 2), softness: 0.2, inverted: false, strength: 1,
});

export type Curve = [number, number, number, number];

export type SpringEasing = { type: 'spring'; stiffness: number; damping: number; mass: number; settling: number };
export type MotionEasing = SpringEasing | { type: 'bounce' } | { type: 'elastic' };
export const makeSpring = (bounce = 0.35): SpringEasing => ({ type: 'spring', stiffness: 100, damping: 20 * (1 - Math.max(0, Math.min(1, bounce)) * 0.85), mass: 1, settling: 0.001 });
export function validateMotionEasing(easing: MotionEasing | undefined) {
  if (easing === undefined) return;
  if (!easing || typeof easing !== 'object' || !['spring','bounce','elastic'].includes(easing.type)) throw new Error('Unknown motion easing.');
  if (easing.type !== 'spring') { if (Object.keys(easing).some(key => key !== 'type')) throw new Error('Bounce/elastic easing accepts type only.'); return; }
  for (const [key, min, max] of [['stiffness',1,1000],['damping',0.1,1000],['mass',0.1,10],['settling',0.0001,0.1]] as const) {
    if (!Number.isFinite(easing[key]) || easing[key] < min || easing[key] > max) throw new Error(`Spring ${key} must be in [${min}, ${max}].`);
  }
  if (Object.keys(easing).some(key => !['type','stiffness','damping','mass','settling'].includes(key))) throw new Error('Unknown spring parameter.');
}

/** Analytic damped step response, time-scaled to the segment's finite settling duration. */
export function motionProgress(progress: number, curve: Curve, easing?: MotionEasing): number {
  if (!easing) return curveProgress(progress, curve);
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  if (easing.type === 'elastic') return 1 + 2 ** (-10 * progress) * Math.sin((progress * 10 - 0.75) * (2 * Math.PI / 3));
  if (easing.type === 'bounce') {
    let t = progress;
    if (t < 1 / 2.75) return 7.5625 * t * t;
    if (t < 2 / 2.75) { t -= 1.5 / 2.75; return 7.5625 * t * t + 0.75; }
    if (t < 2.5 / 2.75) { t -= 2.25 / 2.75; return 7.5625 * t * t + 0.9375; }
    t -= 2.625 / 2.75; return 7.5625 * t * t + 0.984375;
  }
  const frequency = Math.sqrt(easing.stiffness / easing.mass), decay = easing.damping / (2 * easing.mass), ratio = decay / frequency;
  const threshold = easing.settling;
  if (Math.abs(ratio - 1) < 0.0001) {
    const log = -Math.log(threshold), t = progress * (log + Math.log(1 + log) + 2) / frequency;
    return 1 - Math.exp(-frequency * t) * (1 + frequency * t);
  }
  if (ratio < 1) {
    const damped = frequency * Math.sqrt(1 - ratio * ratio), envelope = Math.sqrt(1 + (decay / damped) ** 2);
    const t = progress * Math.log(envelope / threshold) / decay;
    return 1 - Math.exp(-decay * t) * (Math.cos(damped * t) + decay / damped * Math.sin(damped * t));
  }
  const root = Math.sqrt(decay * decay - frequency * frequency), slow = -frequency * frequency / (decay + root), fast = -decay - root;
  const t = progress * Math.log((fast / (fast - slow)) / threshold) / -slow;
  return 1 - (fast * Math.exp(slow * t) - slow * Math.exp(fast * t)) / (fast - slow);
}

export type TransitionSegment = {
  id: string;
  start: number;
  end: number;
  from: number;
  to: number;
  curve: Curve;
  easing?: MotionEasing;
};

export const makeSpringTransition = (id: string, start: number, end: number, from: number, to: number, spring: SpringEasing = makeSpring()): TransitionSegment => {
  validateMotionEasing(spring);
  return { id, start, end, from, to, curve: [0,0,1,1], easing: { ...spring } };
};

export type TextCue = { frame: number; text: string };
export type TextAnimation = {
  enabled: boolean; mode: 'stagger' | 'typewriter' | 'counter'; unit: 'character' | 'word' | 'line';
  start: number; duration: number; stagger: number;
  fromX: number; fromY: number; fromScale: number; fromRotation: number; fromOpacity: number;
  curve: Curve; easing?: MotionEasing;
  counter: { from: number; to: number; decimals: number; prefix: string; suffix: string };
};
export const makeTextAnimation = (mode: TextAnimation['mode'] = 'stagger', start = 0): TextAnimation => ({
  enabled: true, mode, unit: 'word', start, duration: 20, stagger: 3,
  fromX: 0, fromY: 24, fromScale: 1, fromRotation: 0, fromOpacity: 0,
  curve: [0,0,0.58,1], counter: { from: 0, to: 100, decimals: 0, prefix: '', suffix: '' },
});
export const textGraphemes = (text: string) => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map(item => ({ text: item.segment, index: item.index }));
export const textAtFrame = (element: CompositionElement, frame: number): string => {
  const animation = element.textAnimation;
  if (animation?.enabled && animation.mode === 'counter') {
    const progress = frame <= animation.start ? 0 : frame >= animation.start + animation.duration ? 1 : motionProgress((frame - animation.start) / animation.duration, animation.curve, animation.easing), counter = animation.counter;
    return counter.prefix + (counter.from + (counter.to - counter.from) * progress).toFixed(counter.decimals) + counter.suffix;
  }
  let text = element.text ?? '';
  for (const cue of element.textCues ?? []) { if (cue.frame > frame) break; text = cue.text; }
  return text;
};
export function validateTextAnimation(element: CompositionElement) {
  if (element.textCues !== undefined) {
    if (element.kind !== 'text' || !Array.isArray(element.textCues) || element.textCues.length > 200) throw new Error('Text changes require a Text element and at most 200 cues.');
    let previous = -1;
    for (const cue of element.textCues) {
      if (!cue || Object.keys(cue).some(key => !['frame','text'].includes(key)) || !Number.isSafeInteger(cue.frame) || cue.frame <= previous || cue.frame > 1_000_000 || typeof cue.text !== 'string' || cue.text.length > 100_000) throw new Error('Text changes need unique ascending nonnegative whole frames and text.');
      previous = cue.frame;
    }
  }
  const a = element.textAnimation;
  if (a === undefined) return;
  if (element.kind !== 'text' || !a || typeof a !== 'object' || typeof a.enabled !== 'boolean' || !['stagger','typewriter','counter'].includes(a.mode) || !['character','word','line'].includes(a.unit)) throw new Error('Text animation requires a Text element, enabled, mode and unit.');
  if (Object.keys(a).some(key => !['enabled','mode','unit','start','duration','stagger','fromX','fromY','fromScale','fromRotation','fromOpacity','curve','easing','counter'].includes(key))) throw new Error('Unknown text animation field.');
  for (const key of ['start','duration','stagger'] as const) if (!Number.isSafeInteger(a[key]) || a[key] < (key === 'duration' ? 1 : 0) || a[key] > 1_000_000) throw new Error(`Text animation ${key} requires bounded whole frames.`);
  for (const [key,min,max] of [['fromX',-10000,10000],['fromY',-10000,10000],['fromScale',0,10],['fromRotation',-3600,3600],['fromOpacity',0,1]] as const) if (!Number.isFinite(a[key]) || a[key] < min || a[key] > max) throw new Error(`Text animation ${key} must be in [${min}, ${max}].`);
  if (!Array.isArray(a.curve) || a.curve.length !== 4 || !a.curve.every(Number.isFinite) || [a.curve[0],a.curve[2]].some(x => x < 0 || x > 1)) throw new Error('Text animation needs a valid cubic easing curve.');
  validateMotionEasing(a.easing);
  const c = a.counter;
  if (!c || typeof c !== 'object' || Object.keys(c).some(key => !['from','to','decimals','prefix','suffix'].includes(key)) || ![c.from,c.to].every(x => Number.isFinite(x) && Math.abs(x) <= 1e12) || !Number.isInteger(c.decimals) || c.decimals < 0 || c.decimals > 6 || typeof c.prefix !== 'string' || typeof c.suffix !== 'string' || c.prefix.length + c.suffix.length > 200) throw new Error('Counter needs finite values within ±1e12, 0–6 decimals and at most 200 prefix/suffix characters.');
  if (a.enabled && a.mode !== 'counter' && [element.text ?? '', ...(element.textCues ?? []).map(cue => cue.text)].some(text => textGraphemes(text).length > 2000)) throw new Error('Animated text supports at most 2000 graphemes per text state. Split longer copy across Text elements.');
}
export const setTextAnimation = (document: CompositionDocument, id: string, animation: TextAnimation | undefined) => updateElement(document, id, element => {
  const next = { ...element, textAnimation: animation ? structuredClone(animation) : undefined }; validateTextAnimation(next); return next;
});

export type PropertyTrack = {
  property: AnimatableProperty;
  segments: TransitionSegment[];
};

export type ElementBase = Record<BaseProperty, number>;

export type TextAppearance = {
  fontFamily: string;
  fontWeight: number;
  lineHeight: number;
  textAlign: 'left' | 'center' | 'right';
  /** Omitted/layout preserves legacy line-box alignment. Visual aligns glyph bounds; baseline anchors the first line. */
  alignment?: 'layout' | 'baseline' | 'visual';
  /** First alphabetic baseline in element-local pixels; required for baseline alignment. */
  baseline?: number;
  color: string;
  colorTo?: string;
  glowColor?: string;
  italic: boolean;
};

export type ShapeAppearance = {
  /** Native ellipse outline; plain colour fill and centred SVG stroke. */
  ellipse?: boolean;
  fill: string;
  fillTo?: string;
  borderColor: string;
  borderColorTo?: string;
  borderWidth: number;
  radius: number;
  glowColor?: string;
  clipPath?: string;
  maskImage?: string;
};

export type ImageAppearance = {
  src: string;
  fit: 'contain' | 'cover';
  radius: number;
  glowColor?: string;
};

export type VideoAppearance = {
  src: string;
  fit: 'contain' | 'cover';
  /** Source trim in composition frames; media time = (frame - inFrame + sourceStartFrame) / fps. */
  sourceStartFrame: number;
  radius: number;
  /** Omission keeps existing video clips silent. Sound uses the video's source trim. */
  audio?: AudioMix;
};

/** Source trim and fades use composition frames, like Video; gain is linear. */
export type AudioMix = { muted: boolean; gain: number; fadeInFrames: number; fadeOutFrames: number; fadeRange?: { start: number; end: number } };
export type AudioAppearance = AudioMix & { src: string; sourceStartFrame: number };
export type ScriptSegment = { id: string; text: string; label?: string; notes?: string; audioSrc?: string; range?: { inFrame: number; outFrame: number } };
export type CompositionScript = { segments: ScriptSegment[] };
export const SCRIPT_SEGMENT_LIMIT = 200;
export const SCRIPT_TEXT_LIMIT = 100_000;
export const SCRIPT_SEGMENT_TEXT_LIMIT = 10_000;
export const makeAudioAppearance = (src: string): AudioAppearance => ({ src, sourceStartFrame: 0, muted: false, gain: 1, fadeInFrames: 0, fadeOutFrames: 0 });
export function validateAudio(appearance: AudioAppearance, inFrame: number, outFrame: number) {
  if (!appearance || typeof appearance.src !== 'string' || !appearance.src || appearance.src.length > 2000 || typeof appearance.muted !== 'boolean') throw new Error('Audio requires a Media source and boolean muted.');
  if (Object.keys(appearance).some(key => !['src','sourceStartFrame','muted','gain','fadeInFrames','fadeOutFrames','fadeRange'].includes(key))) throw new Error('Audio requires typed parameters only.');
  for (const value of [inFrame, outFrame, appearance.sourceStartFrame, appearance.fadeInFrames, appearance.fadeOutFrames]) if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000) throw new Error('Audio timing must use whole composition frames in [0, 1000000].');
  const range = appearance.fadeRange === undefined ? { start: inFrame, end: outFrame } : appearance.fadeRange;
  if (!range || Object.keys(range).some(key => !['start','end'].includes(key)) || ![range.start, range.end].every(value => Number.isSafeInteger(value) && Math.abs(value) <= 1_000_000) || range.end <= range.start || outFrame <= inFrame || appearance.fadeInFrames + appearance.fadeOutFrames > range.end - range.start) throw new Error('Audio fades must fit a positive whole-frame envelope.');
  if (!Number.isFinite(appearance.gain) || appearance.gain < 0 || appearance.gain > 4) throw new Error('Audio gain must be finite in [0, 4].');
}
export function validateScript(script: CompositionScript | undefined) {
  if (script === undefined) return;
  if (!script || !Array.isArray(script.segments) || script.segments.length > SCRIPT_SEGMENT_LIMIT || Object.keys(script).some(key => key !== 'segments')) throw new Error('Script requires at most 200 segments.');
  const ids = new Set<string>(); let total = 0;
  for (const segment of script.segments) {
    if (!segment || typeof segment.id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(segment.id) || ids.has(segment.id)) throw new Error('Script requires stable unique IDs (1–100 letters, digits, underscores or hyphens).');
    ids.add(segment.id);
    if (typeof segment.text !== 'string' || segment.text.length > SCRIPT_SEGMENT_TEXT_LIMIT) throw new Error('Script segment text is limited to 10000 characters.');
    total += segment.text.length;
    for (const [key, limit] of [['label',200],['notes',2000],['audioSrc',2000]] as const) if (segment[key] !== undefined && (typeof segment[key] !== 'string' || segment[key]!.length > limit)) throw new Error(`Script ${key} must be a string of at most ${limit} characters.`);
    if (Object.keys(segment).some(key => !['id','text','label','notes','audioSrc','range'].includes(key))) throw new Error('Unknown Script segment field.');
    if (segment.range && (Object.keys(segment.range).some(key => !['inFrame','outFrame'].includes(key)) || ![segment.range.inFrame,segment.range.outFrame].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000) || segment.range.outFrame <= segment.range.inFrame)) throw new Error('Script range must be a positive whole-frame interval within [0, 1000000].');
    if (segment.range !== undefined && (!segment.range || typeof segment.range !== 'object')) throw new Error('Script range requires inFrame and outFrame.');
  }
  if (total > SCRIPT_TEXT_LIMIT) throw new Error('Script text is limited to 100000 characters in total.');
}
const editScript = (document: CompositionDocument, edit: (segments: ScriptSegment[]) => ScriptSegment[]): CompositionDocument => {
  const script = { segments: edit(structuredClone(document.script?.segments ?? [])) }; validateScript(script); return { ...document, script };
};
export const addScriptSegment = (document: CompositionDocument, segment: ScriptSegment, index = document.script?.segments.length ?? 0) => editScript(document, segments => {
  if (!Number.isInteger(index) || index < 0 || index > segments.length) throw new Error('Invalid Script insertion index.');
  segments.splice(index, 0, structuredClone(segment)); return segments;
});
export const updateScriptSegment = (document: CompositionDocument, id: string, patch: Partial<Omit<ScriptSegment,'id'>>) => editScript(document, segments => {
  const segment = segments.find(segment => segment.id === id); if (!segment) throw new Error('Script segment not found.');
  Object.assign(segment, patch, { id }); return segments;
});
export const removeScriptSegment = (document: CompositionDocument, id: string) => editScript(document, segments => segments.filter(segment => segment.id !== id));
export const reorderScriptSegment = (document: CompositionDocument, id: string, index: number) => editScript(document, segments => {
  const from = segments.findIndex(segment => segment.id === id); if (from < 0 || !Number.isInteger(index) || index < 0 || index >= segments.length) throw new Error('Invalid Script reorder.');
  segments.splice(index, 0, segments.splice(from, 1)[0]); return segments;
});
export const splitScriptSegment = (document: CompositionDocument, id: string, offset: number, newId: string) => editScript(document, segments => {
  const index = segments.findIndex(segment => segment.id === id), segment = segments[index];
  if (!segment || !Number.isInteger(offset) || offset <= 0 || offset >= segment.text.length) throw new Error('Split inside the segment text.');
  segments.splice(index, 1, { ...segment, text: segment.text.slice(0,offset), audioSrc: undefined }, { id: newId, text: segment.text.slice(offset), label: segment.label, notes: segment.notes }); return segments;
});
export const mergeScriptSegments = (document: CompositionDocument, id: string) => editScript(document, segments => {
  const index = segments.findIndex(segment => segment.id === id); if (index < 0 || index + 1 >= segments.length) throw new Error('Merge requires a following segment.');
  const [first, second] = segments.slice(index,index+2);
  segments.splice(index,2,{ ...first, text: `${first.text}\n${second.text}`, notes: [first.notes,second.notes].filter(Boolean).join('\n') || undefined, audioSrc: undefined, range: undefined }); return segments;
});
export const duplicateScriptSegment = (document: CompositionDocument, id: string, newId: string) => {
  const index = document.script?.segments.findIndex(segment => segment.id === id) ?? -1; if (index < 0) throw new Error('Script segment not found.');
  return addScriptSegment(document,{ ...structuredClone(document.script!.segments[index]), id:newId },index+1);
};
/** Call only after generation returned a verified durable asset. Reject a text edit race. */
export const linkScriptAudio = (document: CompositionDocument, id: string, expectedText: string, src: string) => {
  if (document.script?.segments.find(segment => segment.id === id)?.text !== expectedText) throw new Error('Script changed during generation; the new asset remains in Media.');
  return updateScriptSegment(document,id,{audioSrc:src});
};

export type PathAppearance = {
  stroke: string;
  strokeTo?: string;
  strokeWidth: number;
  fill: string;
  glowColor?: string;
  dash?: number;
};

export type PolygonPoint = { x: number; y: number };

export type FilledPathSegment =
  | { type: 'move'; x: number; y: number }
  | { type: 'line'; x: number; y: number }
  | { type: 'cubic'; c1x: number; c1y: number; c2x: number; c2y: number; x: number; y: number }
  | { type: 'close' };

export type GeometryAppearance = {
  fill: string;
  fillTo?: string;
  stroke: string;
  strokeTo?: string;
  strokeWidth: number;
  lineJoin: 'miter' | 'round' | 'bevel';
  lineCap: 'butt' | 'round' | 'square';
  glowColor?: string;
};

export type MotionPathDefinition = {
  id: string;
  name: string;
  width: number;
  height: number;
  start: { x: number; y: number };
  control1: { x: number; y: number };
  control2: { x: number; y: number };
  end: { x: number; y: number };
};

export type CompositionElement = {
  id: string;
  name: string;
  kind: ElementKind;
  parentId: string | null;
  /** Explicit visual stack level. Higher values render in front of lower values. */
  zIndex?: number;
  visible: boolean;
  locked: boolean;
  /** Active range: inclusive start, exclusive end. Opacity applies only inside it. */
  inFrame: number;
  outFrame: number;
  base: ElementBase;
  /** Omitted preserves legacy shapeAppearance.maskImage; explicit none overrides it. */
  mask?: ElementMask;
  /** Ordered processing after legacy blur/glow and before mask/opacity. */
  effects?: ElementEffect[];
  /** Static completed-layer composition into the parent; omission means normal. */
  blendMode?: BlendMode;
  text?: string;
  textAppearance?: TextAppearance;
  textAnimation?: TextAnimation;
  textCues?: TextCue[];
  shapeAppearance?: ShapeAppearance;
  imageAppearance?: ImageAppearance;
  videoAppearance?: VideoAppearance;
  audioAppearance?: AudioAppearance;
  pathAppearance?: PathAppearance;
  geometryAppearance?: GeometryAppearance;
  points?: PolygonPoint[];
  /** Explicit false admits open strokes using the typed path representation. */
  closed?: boolean;
  segments?: FilledPathSegment[];
  fillRule?: 'nonzero' | 'evenodd';
  motionPathId?: string;
  tracks: PropertyTrack[];
  perspective?: ElementPerspective;
};

export type PolygonElement = CompositionElement & {
  kind: 'polygon';
  points: PolygonPoint[];
  closed: true;
  geometryAppearance: GeometryAppearance;
};

export type FilledPathElement = CompositionElement & {
  kind: 'filled-path';
  segments: FilledPathSegment[];
  geometryAppearance: GeometryAppearance;
  fillRule?: 'nonzero' | 'evenodd';
};
export type AudioElement = CompositionElement & { kind: 'audio'; audioAppearance: AudioAppearance };

export type CompositionDocument = {
  version: number;
  /** Explicit opt-in; documents composed before audio support remain silent. */
  audioEnabled?: boolean;
  sourceRevision?: number;
  id: string;
  name: string;
  /** Legacy metadata key retained unchanged for stored project-document compatibility. */
  presetName: string;
  width: number;
  height: number;
  frameOriginX: number;
  frameOriginY: number;
  fps: number;
  duration: number;
  background: string;
  paths?: MotionPathDefinition[];
  /** Optional authoring data; never rendered or coupled to visual elements. */
  script?: CompositionScript;
  elements: CompositionElement[];
};

export type SelectedTransition = {
  elementId: string;
  property: AnimatableProperty;
  segmentId: string;
};

export const propertyMeta: Record<BaseProperty | MaskProperty | PerspectiveProperty, { label: string; unit: string; colour: string; min: number; max: number; step: number }> = {
  ...Object.fromEntries(Object.keys(perspectivePropertyFields).map(property => [property,{label:property.replace('perspective','Corner').replace(/([A-Z])/g,' $1').trim(),unit:'px',colour:'#63e6d7',min:-1000000,max:1000000,step:0.1}])) as Record<PerspectiveProperty,{label:string;unit:string;colour:string;min:number;max:number;step:number}>,
  x: { label: 'Position X', unit: 'px', colour: '#65a9ff', min: -4000, max: 4000, step: 1 },
  y: { label: 'Position Y', unit: 'px', colour: '#65a9ff', min: -4000, max: 4000, step: 1 },
  width: { label: 'Width', unit: 'px', colour: '#58c7d5', min: 0, max: 4000, step: 1 },
  height: { label: 'Height', unit: 'px', colour: '#58c7d5', min: 0, max: 4000, step: 1 },
  scaleX: { label: 'Scale X', unit: '%', colour: '#ac83ff', min: 0, max: 500, step: 1 },
  scaleY: { label: 'Scale Y', unit: '%', colour: '#ac83ff', min: 0, max: 500, step: 1 },
  rotation: { label: 'Rotation', unit: '°', colour: '#ef9a63', min: -360, max: 360, step: 1 },
  rotationX: { label: 'Rotation X', unit: 'deg', colour: '#f08a72', min: -180, max: 180, step: 1 },
  rotationY: { label: 'Rotation Y', unit: 'deg', colour: '#e879a9', min: -180, max: 180, step: 1 },
  skewX: { label: 'Skew X', unit: 'deg', colour: '#d58cf0', min: -80, max: 80, step: 1 },
  skewY: { label: 'Skew Y', unit: 'deg', colour: '#bb8ff5', min: -80, max: 80, step: 1 },
  opacity: { label: 'Opacity', unit: '%', colour: '#56d79c', min: 0, max: 100, step: 1 },
  fontSize: { label: 'Font size', unit: 'px', colour: '#f0bc5e', min: 1, max: 600, step: 1 },
  letterSpacing: { label: 'Letter spacing', unit: 'px', colour: '#f0bc5e', min: -30, max: 100, step: 0.1 },
  pathProgress: { label: 'Path progress', unit: '%', colour: '#4cc9f0', min: 0, max: 100, step: 1 },
  colorMix: { label: 'Colour mix', unit: '%', colour: '#ff77c8', min: 0, max: 100, step: 1 },
  glow: { label: 'Glow', unit: 'px', colour: '#ffd166', min: 0, max: 160, step: 1 },
  blur: { label: 'Blur', unit: 'px', colour: '#a8dadc', min: 0, max: 80, step: 0.5 },
  reveal: { label: 'Reveal', unit: '%', colour: '#f4a261', min: 0, max: 100, step: 1 },
  maskX: { label: 'Mask X', unit: 'px', colour: '#63e6d7', min: -4000, max: 4000, step: 1 },
  maskY: { label: 'Mask Y', unit: 'px', colour: '#63e6d7', min: -4000, max: 4000, step: 1 },
  maskAngle: { label: 'Mask angle', unit: '°', colour: '#63e6d7', min: -360, max: 360, step: 1 },
  maskExtent: { label: 'Mask extent', unit: 'px', colour: '#63e6d7', min: 0.01, max: 4000, step: 0.01 },
  maskStrength: { label: 'Mask strength', unit: '%', colour: '#63e6d7', min: 0, max: 100, step: 1 },
  maskRadiusX: { label: 'Mask radius X', unit: 'px', colour: '#63e6d7', min: 0.01, max: 4000, step: 0.01 },
  maskRadiusY: { label: 'Mask radius Y', unit: 'px', colour: '#63e6d7', min: 0.01, max: 4000, step: 0.01 },
  maskSoftness: { label: 'Mask softness', unit: '%', colour: '#63e6d7', min: 0, max: 100, step: 1 },
};

export const propertyMetadata = (property: AnimatableProperty, element?: CompositionElement) => {
  if (!isEffectProperty(property)) return propertyMeta[property];
  const parameter = property.split(':')[2];
  const effect = element && effectForProperty(element, property);
  const meta = effect ? effectMeta[effect.type] : parameter === 'radius' ? effectMeta.blur : parameter === 'degrees' ? effectMeta['hue-rotate'] : effectMeta.brightness;
  return { ...meta, label: `${effect ? meta.label : 'Effect'} · ${parameter}`, colour: '#a8dadc' };
};

export const editorValue = (property: AnimatableProperty, value: number) =>
  property === 'opacity' || property === 'scaleX' || property === 'scaleY' || property === 'pathProgress' || property === 'colorMix' || property === 'reveal' || property === 'maskStrength' || property === 'maskSoftness' ? value * 100 : value;

export const documentValue = (property: AnimatableProperty, value: number) =>
  property === 'opacity' || property === 'scaleX' || property === 'scaleY' || property === 'pathProgress' || property === 'colorMix' || property === 'reveal' || property === 'maskStrength' || property === 'maskSoftness' ? value / 100 : value;

export const formatProperty = (property: AnimatableProperty, value: number) => {
  const meta = propertyMetadata(property);
  const displayed = editorValue(property, value);
  return `${Number(displayed.toFixed(meta.step < 1 ? 1 : 0))}${meta.unit}`;
};

const cubicCoordinate = (t: number, p1: number, p2: number) => {
  const inverse = 1 - t;
  return 3 * inverse * inverse * t * p1 + 3 * inverse * t * t * p2 + t * t * t;
};

export const curveProgress = (progress: number, curve: Curve) => {
  const target = Math.min(1, Math.max(0, progress));
  let low = 0;
  let high = 1;
  let parameter = target;
  for (let index = 0; index < 14; index += 1) {
    parameter = (low + high) / 2;
    const x = cubicCoordinate(parameter, curve[0], curve[2]);
    if (x < target) low = parameter;
    else high = parameter;
  }
  return cubicCoordinate(parameter, curve[1], curve[3]);
};

const orderedSegmentsCache = new WeakMap<TransitionSegment[], TransitionSegment[]>();

const orderedSegments = (segments: TransitionSegment[]) => {
  const cached = orderedSegmentsCache.get(segments);
  if (cached) return cached;
  const ordered = segments.length < 2 || segments.every((segment, index) => index === 0 || segments[index - 1].start <= segment.start)
    ? segments
    : [...segments].sort((a, b) => a.start - b.start);
  orderedSegmentsCache.set(segments, ordered);
  return ordered;
};

export const defaultProperty = (element: CompositionElement, property: AnimatableProperty): number => isEffectProperty(property)
  ? (() => { const effect = effectForProperty(element, property); if (!effect) throw new Error('Effect track target or parameter not found.'); return effectValue(effect); })()
  : isPerspectiveProperty(property)
  ? (()=>{const [corner,axis]=perspectivePropertyFields[property];return (element.perspective??makePerspective(element.base.width,element.base.height))[corner][axis];})()
  : isMaskProperty(property)
  ? Number(Object.entries(element.mask && element.mask.type !== 'none' ? element.mask : { ...makeRadialMask(element.base.width, element.base.height), ...makeLinearMask(element.base.width, element.base.height) }).find(([field]) => field === maskPropertyFields[property])?.[1])
  : element.base[property] ?? propertyDefaults[property];

export const setPropertyDefault = (element: CompositionElement, property: AnimatableProperty, value: number): CompositionElement => isEffectProperty(property)
  ? { ...element, effects: element.effects?.map(effect => effect === effectForProperty(element, property) ? { ...effect, [effectMeta[effect.type].parameter]: value } : effect) }
  : isPerspectiveProperty(property)
  ? (()=>{if(!element.perspective)return element;const [corner,axis]=perspectivePropertyFields[property];const next={...element,perspective:{...element.perspective,[corner]:{...element.perspective[corner],[axis]:value}}};validatePerspective(next);return next;})()
  : isMaskProperty(property)
  ? maskProperties(element).includes(property) ? { ...element, mask: { ...element.mask!, [maskPropertyFields[property]]: value } } : element
  : { ...element, base: { ...element.base, [property]: value } };

export const resolveProperty = (element: CompositionElement, property: AnimatableProperty, frame: number) => {
  const track = element.tracks.find((item) => item.property === property);
  if (!track?.segments.length) return defaultProperty(element, property);
  const segments = orderedSegments(track.segments);
  let value = defaultProperty(element, property);
  for (const segment of segments) {
    if (frame < segment.start) return value;
    if (frame <= segment.end) {
      const linear = (frame - segment.start) / Math.max(1, segment.end - segment.start);
      const curved = motionProgress(linear, segment.curve, segment.easing);
      return segment.from + (segment.to - segment.from) * curved;
    }
    value = segment.to;
  }
  return value;
};

const pointOnMotionPath = (path: MotionPathDefinition, progress: number) => {
  const t = Math.max(0, Math.min(1, progress));
  const inverse = 1 - t;
  const coordinate = (start: number, control1: number, control2: number, end: number) =>
    inverse ** 3 * start
    + 3 * inverse ** 2 * t * control1
    + 3 * inverse * t ** 2 * control2
    + t ** 3 * end;
  return {
    x: coordinate(path.start.x, path.control1.x, path.control2.x, path.end.x),
    y: coordinate(path.start.y, path.control1.y, path.control2.y, path.end.y),
  };
};

export const resolveElementPosition = (composition: CompositionDocument, element: CompositionElement, frame: number) => {
  const x = resolveProperty(element, 'x', frame);
  const y = resolveProperty(element, 'y', frame);
  if (element.kind === 'path' || !element.motionPathId) return { x, y };
  const path = composition.paths?.find((item) => item.id === element.motionPathId);
  if (!path) return { x, y };
  const point = pointOnMotionPath(path, resolveProperty(element, 'pathProgress', frame));
  return {
    x: x + point.x - resolveProperty(element, 'width', frame) / 2,
    y: y + point.y - resolveProperty(element, 'height', frame) / 2,
  };
};

type DocumentElementIndex = {
  byId: Map<string, CompositionElement>;
  childrenByParent: Map<string | null, CompositionElement[]>;
  stackedChildrenByParent: Map<string | null, CompositionElement[]>;
};

const documentElementIndexCache = new WeakMap<CompositionElement[], DocumentElementIndex>();

const documentElementIndex = (composition: CompositionDocument) => {
  const cached = documentElementIndexCache.get(composition.elements);
  if (cached) return cached;
  const byId = new Map<string, CompositionElement>();
  const childrenByParent = new Map<string | null, CompositionElement[]>();
  composition.elements.forEach((element) => {
    // Match Array.find semantics if a malformed document contains duplicate IDs.
    if (!byId.has(element.id)) byId.set(element.id, element);
    const children = childrenByParent.get(element.parentId) ?? [];
    children.push(element);
    childrenByParent.set(element.parentId, children);
  });
  const stackedChildrenByParent = new Map<string | null, CompositionElement[]>();
  childrenByParent.forEach((children, parentId) => {
    stackedChildrenByParent.set(parentId, [...children].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0)));
  });
  const index = { byId, childrenByParent, stackedChildrenByParent };
  documentElementIndexCache.set(composition.elements, index);
  return index;
};

export const getElement = (composition: CompositionDocument, id: string | undefined) =>
  id === undefined ? undefined : documentElementIndex(composition).byId.get(id);

const childElements = (composition: CompositionDocument, parentId: string | null) =>
  [...(documentElementIndex(composition).childrenByParent.get(parentId) ?? [])];

export const stackedChildElements = (composition: CompositionDocument, parentId: string | null) =>
  [...(documentElementIndex(composition).stackedChildrenByParent.get(parentId) ?? [])];

export const descendantIds = (composition: CompositionDocument, id: string): string[] => {
  const direct = childElements(composition, id);
  return direct.flatMap((element) => [element.id, ...descendantIds(composition, element.id)]);
};
/** Duplicate an editable subtree atomically; corner/effect track addresses stay target-local. */
export function duplicateElementTree(document:CompositionDocument,id:string,newId:string):CompositionDocument {
  const source=getElement(document,id);
  if(!source||!newId)throw new Error('Duplicate requires an existing element and a new ID.');
  const ids=[id,...descendantIds(document,id)],mapping=new Map(ids.map((old,index)=>[old,index?`${newId}-${index}`:newId]));
  if([...mapping.values()].some(candidate=>getElement(document,candidate)))throw new Error('Duplicate IDs must be new.');
  const copies=ids.map(old=>{
    const element=structuredClone(getElement(document,old)!);element.id=mapping.get(old)!;
    if(old===id){element.name+=' copy';element.base.x+=24;element.base.y+=24;}
    else element.parentId=mapping.get(element.parentId!)!;
    if(element.motionPathId&&mapping.has(element.motionPathId))element.motionPathId=mapping.get(element.motionPathId);
    element.tracks=element.tracks.map(track=>({...track,segments:track.segments.map(segment=>({...segment,id:`${segment.id}-${element.id}`}))}));
    return element;
  });
  return {...document,elements:[...document.elements,...copies]};
}

export const updateElement = (
  composition: CompositionDocument,
  id: string,
  updater: (element: CompositionElement) => CompositionElement,
): CompositionDocument => ({
  ...composition,
  elements: composition.elements.map((element) => (element.id === id ? updater(element) : element)),
});

export const updateElements = (
  composition: CompositionDocument,
  ids: string[],
  updater: (element: CompositionElement) => CompositionElement,
): CompositionDocument => ({
  ...composition,
  elements: composition.elements.map((element) => (ids.includes(element.id) ? updater(element) : element)),
});

export const findSegment = (composition: CompositionDocument, selection: SelectedTransition | null) => {
  if (!selection) return undefined;
  const element = getElement(composition, selection.elementId);
  const track = element?.tracks.find((item) => item.property === selection.property);
  const segment = track?.segments.find((item) => item.id === selection.segmentId);
  return element && track && segment ? { element, track, segment } : undefined;
};

export const updateSegment = (
  composition: CompositionDocument,
  selection: SelectedTransition,
  updater: (segment: TransitionSegment) => TransitionSegment,
): CompositionDocument => {
  const context = findSegment(composition, selection);
  return context ? authorTransition(composition, selection.elementId, selection.property, updater(context.segment)) : composition;
};

/** Add/replace a transition and contain its rendered frames. Choose preserve for deliberate dormant tracks. */
export const authorTransition = (
  composition: CompositionDocument,
  elementId: string,
  property: AnimatableProperty,
  segment: TransitionSegment,
  activeRange: 'extend' | 'preserve' = 'extend',
): CompositionDocument => {
  if (![segment.start, segment.end, segment.from, segment.to].every(Number.isFinite) || segment.end <= segment.start) {
    throw new Error('Transition needs finite values and end greater than start.');
  }
  if (property === 'maskExtent' && (segment.from <= 0 || segment.to <= 0)) throw new Error('Mask extent transition values must be positive local pixels.');
  if (['maskRadiusX', 'maskRadiusY'].includes(property) && [segment.from, segment.to].some(value => value <= 0)) throw new Error('Mask radius transition values must be positive local pixels.');
  if (property === 'maskSoftness' && [segment.from, segment.to].some(value => value < 0 || value > 1)) throw new Error('Mask softness transition values must be in [0, 1].');
  if (property === 'maskStrength' && [segment.from, segment.to].some(value => value < 0 || value > 1)) throw new Error('Mask strength transition values must be in [0, 1].');
  if (activeRange === 'extend' && (segment.end < 0 || segment.start >= composition.duration)) {
    throw new Error('Transition is outside the composition. Change its timing.');
  }
  return updateElement(composition, elementId, (element) => {
    if (isEffectProperty(property)) {
      const effect = effectForProperty(element, property);
      if (!effect) throw new Error('Add the effect before animating its typed parameter.');
      const meta = effectMeta[effect.type];
      if ([segment.from, segment.to].some(value => value < meta.min || value > meta.max)) throw new Error('Effect transition endpoints exceed parameter bounds.');
    }
    if (isMaskProperty(property) && !maskProperties(element).includes(property)) throw new Error('Add a linear mask or radial mask with the matching property before animating it.');
    if (isPerspectiveProperty(property) && (!element.perspective || !canPerspectiveElement(element.kind))) throw new Error('Enable perspective on Image or Group before animating corners.');
    const existing = element.tracks.find((track) => track.property === property);
    const segments = [...(existing?.segments.filter((item) => item.id !== segment.id) ?? []), segment].sort((a, b) => a.start - b.start);
    return {
      ...element,
      inFrame: activeRange === 'extend' ? Math.min(element.inFrame, Math.max(0, Math.floor(segment.start))) : element.inFrame,
      outFrame: activeRange === 'extend' ? Math.max(element.outFrame, Math.min(composition.duration, Math.floor(segment.end) + 1)) : element.outFrame,
      tracks: existing ? element.tracks.map((track) => track === existing ? { ...track, segments } : track) : [...element.tracks, { property, segments }],
    };
  });
};

/** Parent ranges still gate descendants; authoring a child never rewrites its ancestors. */
export const activeRangeForElement = (composition: CompositionDocument, element: CompositionElement) => {
  let start = Math.max(0, element.inFrame), end = Math.min(composition.duration, element.outFrame);
  const seen = new Set<string>([element.id]);
  let parent = getElement(composition, element.parentId ?? undefined);
  while (parent && !seen.has(parent.id)) {
    seen.add(parent.id);
    start = Math.max(start, parent.inFrame); end = Math.min(end, parent.outFrame);
    parent = getElement(composition, parent.parentId ?? undefined);
  }
  return { start, end };
};

export const transitionOutsideRange = (range: { start: number; end: number }, segment: TransitionSegment, duration: number) =>
  segment.start < range.start || segment.start >= range.end || Math.min(duration - 1, segment.end) >= range.end;

const propertyDefaults: ElementBase = {
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  rotationX: 0,
  rotationY: 0,
  skewX: 0,
  skewY: 0,
  opacity: 1,
  fontSize: 32,
  letterSpacing: 0,
  pathProgress: 0,
  colorMix: 0,
  glow: 0,
  blur: 0,
  reveal: 1,
};

export const makeBase = (values: Partial<ElementBase> = {}): ElementBase => ({
  ...propertyDefaults,
  ...values,
});

/** Visible static path; override pathProgress with 0 for an animated draw-on. */
export const makePathBase = (values: Partial<ElementBase> = {}): ElementBase => makeBase({ pathProgress: 1, ...values });

/** Stretch a project raster asset across a shape's full box. */
export const makeImageFill = (src: string): string => {
  if (typeof src !== 'string' || !src || /["\\\u0000-\u001f\u007f]/.test(src)) throw new Error('Image fill source must be a nonempty direct asset URL without double quotes, backslashes or control characters. Use a project asset URL.');
  return `url("${src}") center / 100% 100% no-repeat`;
};

export const makeTransition = (
  id: string,
  start: number,
  end: number,
  from: number,
  to: number,
  curve: Curve = [0.22, 1, 0.36, 1],
): TransitionSegment => ({ id, start, end, from, to, curve });
