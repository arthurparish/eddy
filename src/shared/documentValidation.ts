import { DOCUMENT_VERSION, validateAudio, validateScript, validateMotionEasing, validateTextAnimation, canMaskElement, isMaskProperty, maskProperties, isEffectProperty, effectForProperty, effectMeta, validateEffects, validateBlendMode, validatePerspective, isPerspectiveProperty, propertyMeta, type AnimatableProperty, type CompositionDocument } from '../editor/document';
import { SOURCE_BYTE_LIMIT, sourceForDocument, validateSourceFiles } from './compositionSession';
import { documentAssets } from './documentAssets';

const object = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const number = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.length <= 100_000;
export function validateDocument(value: unknown): asserts value is CompositionDocument {
  const actual = (v: unknown) => typeof v === 'string' ? `${JSON.stringify(v.slice(0, 120))}${v.length > 120 ? ` (${v.length} characters)` : ''}` : Array.isArray(v) ? `${v.length} items` : v === undefined ? 'missing' : String(v);
  const fail = (field: string, v: unknown, rule: string, correction: string): never => { throw new Error(`${field}: got ${actual(v)}; expected ${rule}. ${correction}`); };
  const check = (valid: boolean, field: string, v: unknown, rule: string, correction: string) => { if (!valid) fail(field, v, rule, correction); };
  const string = (field: string, v: unknown) => check(text(v), field, v, 'a string of at most 100000 characters', 'Provide a string or shorten it.');
  const finite = (field: string, v: unknown) => check(number(v), field, v, 'a finite number', 'Provide a finite numeric value.');
  const coordinates = (field: string, v: unknown) => {
    if (!object(v)) return fail(field, v, 'an {x, y} point', 'Provide finite x and y coordinates.');
    finite(`${field}.x`, v.x); finite(`${field}.y`, v.y);
  };
  if (!object(value)) return fail('document', value, 'an object', 'Return a CompositionDocument object.');
  check(value.version === DOCUMENT_VERSION, 'document.version', value.version, `${DOCUMENT_VERSION}`, `Set version to ${DOCUMENT_VERSION}.`);
  for (const key of ['id','name','presetName','background']) string(`document.${key}`, value[key]);
  check(!!value.name.trim() && value.name.length <= 200, 'document.name', value.name, 'a nonblank name of at most 200 characters', 'Set a shorter, nonblank name.');
  for (const [key, maximum] of [['width',16000],['height',16000],['fps',120],['duration',1_000_000]] as const) {
    check(number(value[key]) && value[key] > 0 && value[key] <= maximum, `document.${key}`, value[key], `a finite number > 0 and <= ${maximum}`, `Set ${key} within that range.`);
  }
  check(Number.isInteger(value.duration), 'document.duration', value.duration, 'an integer frame count', 'Use whole frames.');
  for (const key of ['frameOriginX','frameOriginY']) finite(`document.${key}`, value[key]);
  if (value.sourceRevision !== undefined) check(Number.isSafeInteger(value.sourceRevision), 'document.sourceRevision', value.sourceRevision, 'a safe integer', 'Use an integer source revision.');
  if (value.audioEnabled !== undefined) check(typeof value.audioEnabled === 'boolean', 'document.audioEnabled', value.audioEnabled, 'a boolean', 'Enable composition audio explicitly.');
  check(Array.isArray(value.elements), 'document.elements', value.elements, 'an array', 'Provide an elements array.');
  check(value.elements.length <= 5000, 'document.elements', value.elements, 'at most 5000 elements', 'Reduce the element count.');
  if (value.elements.some((element: any) => element?.perspective?.enabled || element?.textAnimation?.enabled || element?.textCues?.length || Array.isArray(element?.tracks) && element.tracks.some((track:any)=>Array.isArray(track?.segments) && track.segments.some((segment:any)=>segment?.easing)) || element?.effects?.length || element?.blendMode && element.blendMode !== 'normal')) {
    check(value.width <= 4096 && value.height <= 4096 && value.width * value.height <= 16777216, 'document.completedLayerSurfaces', [value.width, value.height], 'at most 4096px per side / 16777216 pixels', 'Reduce the effect/blend composition dimensions.');
    check(!value.elements.some((element: any) => element?.base && ['rotationX', 'rotationY'].some(property => element.base[property] !== 0 || element.tracks?.some((track: any) => track.property === property && track.segments?.some((segment: any) => segment.from !== 0 || segment.to !== 0)))), 'document.completedLayerPerspective', 'perspective', 'a 2D effect/blend composition', 'Remove X/Y rotation before adding effects or blend modes.');
  }
  if (value.elements.some((element: any) => element?.blendMode && element.blendMode !== 'normal')) check(!value.elements.some((element: any) => element?.kind === 'video'), 'document.blendVideo', 'Video in blend scene', 'a blend composition without Video', 'Video blend scenes, including Video inside Groups, are deferred pending native paint parity.');
  if(value.elements.some((element:any)=>element?.perspective?.enabled))check(!value.elements.some((element:any)=>element?.kind==='video'),'document.perspectiveVideo','Video in corner-pin scene','a corner-pin scene without Video','Video with corner-pin scene surfaces is deferred pending native decode/paint parity.');
  if (value.paths !== undefined) check(Array.isArray(value.paths), 'document.paths', value.paths, 'an array', 'Provide a paths array or omit it.');
  validateScript(value.script);
  const ids = new Map<string, string | null>();
  const groups = new Set<string>();
  const paths = new Set<string>();
  for (const [index, p] of (value.paths ?? []).entries()) {
    const at = `paths[${index}]${object(p) && text(p.id) ? ` (id ${actual(p.id)})` : ''}`;
    if (!object(p)) return fail(at, p, 'a motion path object', 'Provide a MotionPathDefinition.');
    for (const key of ['id','name']) string(`${at}.${key}`, p[key]);
    check(!paths.has(p.id), `${at}.id`, p.id, 'a unique path ID', 'Rename this path and update its motionPathId references.');
    for (const key of ['start','end','control1','control2']) coordinates(`${at}.${key}`, p[key]);
    for (const key of ['width','height']) finite(`${at}.${key}`, p[key]);
    paths.add(p.id);
  }
  for (const [index, e] of value.elements.entries()) {
    const at = `elements[${index}]${object(e) && text(e.id) ? ` (id ${actual(e.id)})` : ''}`;
    if (!object(e)) return fail(at, e, 'an element object', 'Provide a CompositionElement.');
    string(`${at}.id`, e.id); string(`${at}.name`, e.name);
    check(!!e.id && !ids.has(e.id), `${at}.id`, e.id, 'a nonempty unique element ID', 'Set a nonempty ID unused by other elements.');
    check(['group','text','shape','polygon','filled-path','image','video','audio','path'].includes(e.kind), `${at}.kind`, e.kind, 'group, text, shape, polygon, filled-path, image, video, audio or path', 'Choose a supported element kind.');
    check(e.parentId === null || text(e.parentId), `${at}.parentId`, e.parentId, 'null or a group ID string', 'Use null for a root element or an existing group ID.');
    for (const key of ['visible','locked']) check(typeof e[key] === 'boolean', `${at}.${key}`, e[key], 'a boolean', 'Use true or false.');
    for (const key of ['inFrame','outFrame']) finite(`${at}.${key}`, e[key]);
    check(e.outFrame > e.inFrame, `${at}.outFrame`, e.outFrame, `greater than inFrame (${e.inFrame})`, 'Increase outFrame or decrease inFrame.');
    if (!object(e.base)) return fail(`${at}.base`, e.base, 'an ElementBase object', 'Use makeBase() or makePathBase() from ./sdk/document.');
    for (const key of Object.keys(propertyMeta)) if (!isMaskProperty(key as AnimatableProperty) && !isPerspectiveProperty(key)) finite(`${at}.base.${key}`, e.base[key]);
    try { validateEffects(e as CompositionDocument['elements'][number]); } catch (error) { throw new Error(`${at}.effects: ${String(error)}`); }
    try { validateBlendMode(e as CompositionDocument['elements'][number]); } catch (error) { throw new Error(`${at}.blendMode: ${String(error)}`); }
    try { validatePerspective(e as CompositionDocument['elements'][number]); } catch (error) { throw new Error(`${at}.perspective: ${String(error)}`); }
    if (e.mask !== undefined) {
      const field = `${at}.mask`, mask = e.mask;
      if (!object(mask)) return fail(field, mask, 'a typed mask object', 'Use {type: "none"}, makeLinearMask() or makeRadialMask() from ./sdk/document.');
      check(['none', 'linear', 'radial'].includes(mask.type), `${field}.type`, mask.type, 'none, linear or radial', 'Use makeLinearMask() or makeRadialMask() from ./sdk/document.');
      const fields = mask.type === 'none' ? ['type'] : ['type', 'enabled', 'x', 'y', 'angle', 'inverted', 'strength', ...(mask.type === 'radial' ? ['radiusX', 'radiusY', 'softness'] : ['extent'])];
      check(Object.keys(mask).every(key => fields.includes(key)), field, mask, 'explicit mask fields only', 'Use typed numeric parameters, not CSS expressions.');
      if (mask.type !== 'none') {
        check(canMaskElement(e.kind), field, e.kind, 'a Shape, Polygon, filled path, Image or Text target', 'Remove the mask from this unsupported element kind.');
        for (const key of ['enabled', 'inverted']) check(typeof mask[key] === 'boolean', `${field}.${key}`, mask[key], 'a boolean', 'Use true or false.');
        for (const key of ['x', 'y', 'angle', 'strength', ...(mask.type === 'radial' ? ['radiusX', 'radiusY', 'softness'] : ['extent'])]) finite(`${field}.${key}`, mask[key]);
        for (const key of mask.type === 'radial' ? ['radiusX', 'radiusY'] : ['extent']) check(mask[key] > 0, `${field}.${key}`, mask[key], 'greater than zero in local pixels', 'Use a positive extent or radius.');
        if (mask.type === 'radial') check(mask.softness >= 0 && mask.softness <= 1, `${field}.softness`, mask.softness, 'in [0, 1]', 'Use the inward normalized transition fraction.');
        check(mask.strength >= 0 && mask.strength <= 1, `${field}.strength`, mask.strength, 'in [0, 1]', 'Use 0 for unchanged alpha or 1 for a complete fade.');
      }
    }
    check(Array.isArray(e.tracks), `${at}.tracks`, e.tracks, 'an array', 'Use [] for a static element.');
    if (e.zIndex !== undefined) finite(`${at}.zIndex`, e.zIndex);
    if (e.motionPathId) check(paths.has(e.motionPathId), `${at}.motionPathId`, e.motionPathId, 'an ID in document.paths', 'Add the MotionPathDefinition or correct motionPathId.');
    for (const [trackIndex, track] of e.tracks.entries()) {
      const field = `${at}.tracks[${trackIndex}]`;
      if (!object(track)) return fail(field, track, 'a property track object', 'Provide property and segments.');
      check(typeof track.property === 'string' && (Object.hasOwn(propertyMeta, track.property) || isEffectProperty(track.property)), `${field}.property`, track.property, 'an AnimatableProperty or effect:<stable ID>:<parameter>', 'Choose an existing typed parameter.');
      const effect = effectForProperty(e as CompositionDocument['elements'][number], track.property);
      if (isEffectProperty(track.property)) check(!!effect, `${field}.property`, track.property, 'an existing effect ID with its matching parameter', 'Add the effect first or remove this orphan track.');
      if (isEffectProperty(track.property)) check(!e.tracks.slice(0, trackIndex).some((other: {property: string}) => other.property === track.property), `${field}.property`, track.property, 'one track per effect parameter', 'Merge segments into the existing track.');
      if (isMaskProperty(track.property)) check(maskProperties(e as CompositionDocument['elements'][number]).includes(track.property), `${field}.property`, track.property, 'a matching typed mask parameter on this element', 'Add the matching mask before authoring its numeric tracks.');
      if (isPerspectiveProperty(track.property)) check(!!e.perspective, `${field}.property`, track.property, 'a perspective record on Image or Group', 'Enable perspective before adding corner tracks.');
      check(Array.isArray(track.segments), `${field}.segments`, track.segments, 'an array', 'Provide transition segments or [].');
      for (const [segmentIndex, s] of track.segments.entries()) {
        const segment = `${field}.segments[${segmentIndex}]`;
        if (!object(s)) return fail(segment, s, 'a transition object', 'Use makeTransition() from ./sdk/document.');
        string(`${segment}.id`, s.id);
        for (const key of ['start','end','from','to']) finite(`${segment}.${key}`, s[key]);
        if (effect) for (const key of ['from', 'to']) { const meta = effectMeta[effect.type]; check(s[key] >= meta.min && s[key] <= meta.max, `${segment}.${key}`, s[key], `in [${meta.min}, ${meta.max}]`, 'Keep effect endpoints in bounds.'); }
        if (['maskExtent', 'maskRadiusX', 'maskRadiusY', 'maskStrength', 'maskSoftness'].includes(track.property)) for (const key of ['from', 'to']) {
          const positive = ['maskExtent', 'maskRadiusX', 'maskRadiusY'].includes(track.property);
          check(positive ? s[key] > 0 : s[key] >= 0 && s[key] <= 1, `${segment}.${key}`, s[key], positive ? 'a positive local extent/radius' : 'strength/softness in [0, 1]', 'Keep mask transition endpoints in the supported range.');
        }
        if (isPerspectiveProperty(track.property)) for (const key of ['from','to']) check(Math.abs(s[key])<=1_000_000,`${segment}.${key}`,s[key],'a bounded target-local corner coordinate','Use coordinates inside [-1000000,1000000]; each animated frame also validates quad/surface bounds.');
        check(s.end > s.start, `${segment}.end`, s.end, `greater than start (${s.start})`, 'Increase end or decrease start.');
        check(Array.isArray(s.curve) && s.curve.length === 4, `${segment}.curve`, s.curve, 'exactly 4 cubic Bezier coordinates [x1,y1,x2,y2]', 'Provide four numbers or use makeTransition() for the default curve.');
        s.curve.forEach((v: unknown, i: number) => finite(`${segment}.curve[${i}]`, v));
        for (const i of [0,2]) check(s.curve[i] >= 0 && s.curve[i] <= 1, `${segment}.curve[${i}]`, s.curve[i], 'an x coordinate in [0, 1]', 'Clamp this easing x coordinate to 0–1.');
        validateMotionEasing(s.easing);
      }
    }
    if (e.kind === 'text') string(`${at}.text`, e.text);
    validateTextAnimation(e as CompositionDocument['elements'][number]);
    const required = e.kind === 'text' ? ['textAppearance','fontFamily','color'] : e.kind === 'shape' ? ['shapeAppearance','fill','borderColor'] : e.kind === 'image' ? ['imageAppearance','src'] : e.kind === 'video' ? ['videoAppearance','src'] : e.kind === 'path' ? ['pathAppearance','stroke'] : ['polygon','filled-path'].includes(e.kind) ? ['geometryAppearance','fill','stroke'] : [];
    if (required.length) {
      const [key, ...fields] = required;
      if (!object(e[key])) return fail(`${at}.${key}`, e[key], `an appearance object for kind ${e.kind}`, `Provide ${key}; query ${e.kind === 'filled-path' || e.kind === 'polygon' ? 'geometry' : e.kind === 'path' ? 'paths' : e.kind === 'image' ? 'images' : e.kind} capabilities for its type.`);
      for (const field of fields) string(`${at}.${key}.${field}`, e[key][field]);
    }
    if (e.kind === 'image' || e.kind === 'video') {
      const key = e.kind === 'image' ? 'imageAppearance' : 'videoAppearance';
      check(['contain','cover'].includes(e[key].fit), `${at}.${key}.fit`, e[key].fit, 'contain or cover', 'Choose contain or cover; use makeImageFill() on a shape for full-box stretch.');
    }
    if (e.kind === 'audio') validateAudio(e.audioAppearance,e.inFrame,e.outFrame);
    if (e.kind === 'text') {
      const a = e.textAppearance;
      if (a.alignment !== undefined) check(['layout','baseline','visual'].includes(a.alignment), `${at}.textAppearance.alignment`, a.alignment, 'layout, baseline or visual', 'Omit alignment to preserve ordinary line-box positioning.');
      if (a.baseline !== undefined || a.alignment === 'baseline') finite(`${at}.textAppearance.baseline`, a.baseline);
    }
    if (e.kind === 'video') {
      if (e.videoAppearance.audio !== undefined) {
        check(object(e.videoAppearance.audio) && Object.keys(e.videoAppearance.audio).every(key => ['muted','gain','fadeInFrames','fadeOutFrames','fadeRange'].includes(key)), `${at}.videoAppearance.audio`, e.videoAppearance.audio, 'typed audio mix settings', 'Use muted, gain, fadeInFrames and fadeOutFrames.');
        validateAudio({ ...e.videoAppearance.audio, src: e.videoAppearance.src, sourceStartFrame: e.videoAppearance.sourceStartFrame }, e.inFrame, e.outFrame);
      }
      check(Number.isSafeInteger(e.videoAppearance.sourceStartFrame) && e.videoAppearance.sourceStartFrame >= 0, `${at}.videoAppearance.sourceStartFrame`, e.videoAppearance.sourceStartFrame, 'a nonnegative safe integer in composition frames', 'Set the source trim in whole frames, or use 0.');
      check(number(e.videoAppearance.radius) && e.videoAppearance.radius >= 0, `${at}.videoAppearance.radius`, e.videoAppearance.radius, 'a finite number >= 0', 'Use a nonnegative corner radius.');
    }
    for (const key of ['textAppearance','shapeAppearance','imageAppearance','pathAppearance','geometryAppearance']) {
      const appearance = e[key];
      if (appearance === undefined) continue;
      if (!object(appearance)) return fail(`${at}.${key}`, appearance, 'an appearance object', 'Provide the appearance object or omit it.');
      for (const field of ['colorTo','glowColor','fillTo','strokeTo','borderColorTo','clipPath','maskImage']) if (appearance[field] !== undefined) string(`${at}.${key}.${field}`, appearance[field]);
      for (const field of ['fontWeight','lineHeight','borderWidth','radius','strokeWidth','dash']) if (appearance[field] !== undefined) finite(`${at}.${key}.${field}`, appearance[field]);
    }
    if (e.shapeAppearance?.ellipse !== undefined) {
      check(typeof e.shapeAppearance.ellipse === 'boolean', `${at}.shapeAppearance.ellipse`, e.shapeAppearance.ellipse, 'boolean', 'Use true for a native ellipse.');
      if(e.shapeAppearance.ellipse) check(![e.shapeAppearance.fill,e.shapeAppearance.fillTo??''].some(s=>/url\(|gradient\(/i.test(s)), `${at}.shapeAppearance.fill`, e.shapeAppearance.fill, 'a plain ellipse colour', 'Use plain fill for ellipse geometry.');
    }
    if (e.kind === 'polygon') {
      check(Array.isArray(e.points) && e.points.length >= 3, `${at}.points`, e.points, 'at least 3 points', 'Provide three or more {x, y} points.');
      e.points.forEach((p: unknown, i: number) => coordinates(`${at}.points[${i}]`, p));
      check(e.closed === true, `${at}.closed`, e.closed, 'true for a polygon', 'Set closed: true; use kind path for an open connector.');
    }
    if (e.kind === 'filled-path') {
      check(Array.isArray(e.segments), `${at}.segments`, e.segments, 'an array of typed path segments', 'Provide move, line/cubic and close segments.');
      check(e.segments[0]?.type === 'move', `${at}.segments[0].type`, e.segments[0]?.type, 'move as the first segment', 'Start the filled path with {type: "move", x, y}.');
      if (e.closed === false) check(e.geometryAppearance.fill === 'none', `${at}.closed`, e.closed, 'an open or mixed-subpath stroke with fill none', 'Use fill: "none" for open typed geometry.');
      else check(e.segments.at(-1)?.type === 'close', `${at}.segments[${e.segments.length - 1}].type`, e.segments.at(-1)?.type, 'close as the final segment (filled-path closure)', 'Append {type: "close"} to close the silhouette. For an open connector use kind "path", motionPathId and makePathBase(); query paths.');
      check(e.segments.some((s: unknown) => object(s) && ['line','cubic'].includes(s.type)), `${at}.segments`, e.segments, 'at least one line or cubic segment', 'Add drawable geometry between move and close.');
      let subpathOpen=false;
      e.segments.forEach((s: unknown, i: number) => {
        const field = `${at}.segments[${i}]`;
        if (!object(s)) return fail(field, s, 'a typed segment object', 'Provide a move, line, cubic or close segment.');
        check(['move','line','cubic','close'].includes(s.type), `${field}.type`, s.type, 'move, line, cubic or close', 'Choose a supported FilledPathSegment type.');
        if(s.type==='move') { check(e.closed===false || !subpathOpen,field,s,'closed preceding filled subpath','Close each filled subpath before the next move.'); subpathOpen=true; }
        else { check(subpathOpen,field,s,'an active subpath','Start each subpath with move.'); if(s.type==='close')subpathOpen=false; }
        if (s.type !== 'close') coordinates(field, s);
        if (s.type === 'cubic') for (const key of ['c1x','c1y','c2x','c2y']) finite(`${field}.${key}`, s[key]);
      });
    }
    ids.set(e.id, e.parentId);
    if (e.kind === 'group') groups.add(e.id);
  }
  for (const [index, e] of value.elements.entries()) {
    const id = e.id;
    const field = `elements[${index}] (id ${actual(id)}).parentId`;
    const seen = new Set<string>([id]);
    let perspectiveDepth = e.perspective?.enabled ? 1 : 0;
    let parent = ids.get(id);
    while (parent !== null && parent !== undefined) {
      check(ids.has(parent), field, parent, 'an existing group ID in the ancestry', 'Add the missing group, correct parentId or use null.');
      check(!seen.has(parent), field, parent, 'acyclic parent ancestry', 'Remove the parent cycle; an element cannot contain itself.');
      check(groups.has(parent), field, parent, 'a group parent (non-group parents cannot contain elements)', 'Only groups can contain elements; use a group ID or null.');
      const ancestor=value.elements.find((item:any)=>item.id===parent);
      if (ancestor?.perspective?.enabled) perspectiveDepth++;
      check(perspectiveDepth<=4,field,perspectiveDepth,'at most four nested perspective surfaces','Reduce nested planes.');
      if(e.kind==='video')check(!ancestor?.perspective?.enabled,field,e.kind,'non-Video perspective content','Video perspective is deferred; keep Video outside the plane.');
      seen.add(parent); parent = ids.get(parent);
    }
  }
  if (value.elements.some((e:any)=>e.perspective?.enabled)) check(!value.elements.some((e:any)=>['rotationX','rotationY'].some(property=>e.base[property]!==0 || e.tracks.some((track:any)=>track.property===property&&track.segments.some((s:any)=>s.from!==0||s.to!==0)))),'document.perspectiveLegacy3D','X/Y rotation','ordinary 2D transforms with corner pin','Use the four canonical corners or plane convenience operation instead of legacy X/Y rotation in this scene.');
  // Admission must guarantee the built-in manual-edit → agent-source round trip.
  documentAssets(value as CompositionDocument);
  const source = sourceForDocument(value as CompositionDocument);
  try { validateSourceFiles(source); }
  catch { return fail('document.encodedSource', new TextEncoder().encode(JSON.stringify(source)).length, `at most ${SOURCE_BYTE_LIMIT} bytes (900 KB encoded source baseline limit)`, 'Reduce document content before saving or building.'); }
}
