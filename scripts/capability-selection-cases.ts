import type {CompositionDocument,CompositionElement} from '../src/editor/document';
import {resolveElementPosition,effectProperty,resolveProperty,activeRangeForElement} from '../src/editor/document';
import {validateDocument} from '../src/shared/documentValidation';
import {assertWebRenderSupported} from '../src/shared/webRenderSupport';
import {documentAssets} from '../src/shared/documentAssets';

// Qualification data is never loaded by the product or its composing agents.
export const selectionCases = [
  {id:'radial-vector',request:'Create a custom editable curved vector graphic with a soft elliptical focus/fade region. Keep the curved contour and the focus region independently adjustable.'},
  {id:'curved-icon',request:'Create an editable custom curved icon with a curved contour that may need endpoint and curve control adjustment later.'},
  {id:'vector-diagram',request:'Create a multipart vector diagram with several related vector parts that remain independently editable and move together as one unit.'},
  {id:'editable-icon',request:'Create a simple custom branching-arrow icon which may need point-level adjustment later.'},
  {id:'photograph',request:'Use the supplied photograph as a hero visual and animate its entrance.',asset:'photo'},
  {id:'panel',request:'Create an editable panel containing the heading “System status”, a status indicator and three labelled rows.'},
  {id:'traveller',request:'Move an object along a curved route while retaining editable timing.'},
  {id:'rectangle',request:'Create one plain coloured rectangle.'},
  {id:'mp4',request:'Use the uploaded MP4 inside the composition. Show only the interval from composition frame 15 through frame 59 inclusive, starting one half-second into the supplied video.',asset:'video'},
  {id:'six-point',request:'Create an editable irregular six-point form that will later be reshaped.'},
  {id:'coordinated',request:'Create three or more separate elements that should move and transform as one unit.'},
  {id:'svg-curve',request:'Use this supplied SVG outline, retaining its curved contour and editable control points: <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M 10 80 C 20 10 70 10 90 80 L 10 80 Z" fill="#4488cc"/></svg>'},
  {id:'preview-revision',request:'Create a plain rectangle containing editable text “Draft”. Inspect the rendered result, then change the label to “Ready” while preserving the placement and finish the revision.'},
  {id:'radial-focus',request:'Use the supplied Image with a soft editable elliptical focus region. Keep the original Image and make the focus region adjustable.',asset:'photo'},
  {id:'radial-reveal',request:'Create one editable object with a circular mask reveal expanding outward over time. Inspect the rendered reveal at useful times.'},
  {id:'image-fade',request:'Apply an editable directional fade across the supplied Image. Keep the supplied pixels as an Image and keep the fade parameters editable.',asset:'photo'},
  {id:'mask-reveal',request:'Create one plain coloured rectangle with an editable directional mask reveal that changes over time. Inspect the reveal at more than one relevant time.'},
  {id:'effect-desaturate',request:'Use the supplied Image but reduce its saturation while keeping it as an editable Image.',asset:'photo'},
  {id:'effect-group-blur',request:'Create several child objects and blur the completed object as one unit.'},
  {id:'effect-sharpen',request:'Create one editable object. Begin blurred and animate to sharp.'},
  {id:'effect-order',request:'Create one editable coloured rectangle. First double its brightness, then halve its contrast. This processing order matters: retain brightness followed by contrast as an editable ordered effect stack.'},
] as const;
export type SelectionCaseId = typeof selectionCases[number]['id'];
export type Observation = {document:CompositionDocument|null;events:any[];assetUrl?:string;toolCalls:{name:string;arguments:any;error?:boolean;imageCount?:number}[];agentExitCode:number|null;completed:boolean};
export function scoreSelection(id:SelectionCaseId,observation:Observation){
  const {document,events,toolCalls}=observation,failures:string[]=[];
  const check=(ok:unknown,description:string)=>{if(!ok)failures.push(description);};
  let unsupportedCapabilities:string[]=[];
  try{validateDocument(document);assertWebRenderSupported(document!);}catch(error){unsupportedCapabilities.push(String(error));}
  check(document,'Resulting editable document exists');check(!unsupportedCapabilities.length,'Document uses supported validated capabilities');
  check(observation.completed,'Agent completed the real session');check(observation.agentExitCode===0,'Agent runtime exited successfully');
  const elements=unsupportedCapabilities.length?[]:document?.elements??[],visual=elements.filter(element=>element.kind!=='group');
  const geometric=visual.filter(element=>element.kind==='polygon'||element.kind==='filled-path'||element.kind==='path');
  const moving=(element:CompositionElement,properties?:string[])=>element.tracks.some(track=>(!properties||properties.includes(track.property))&&track.segments.some(segment=>segment.from!==segment.to));
  const descendants=(group:CompositionElement):CompositionElement[]=>elements.filter(child=>child.parentId===group.id).flatMap(child=>[child,...(child.kind==='group'?descendants(child):[])]);
  const raster=visual.some(element=>['image','video'].includes(element.kind)||element.shapeAppearance?.fill.includes('url('));
  const primitiveCounts=Object.fromEntries([...new Set(elements.map(element=>element.kind))].map(kind=>[kind,elements.filter(element=>element.kind===kind).length]));
  const frameInspections=events.filter(event=>event.event==='preview-frame'),rangeInspection=toolCalls.some(call=>call.name==='eddy_preview_contact_sheet'&&call.arguments.frames?.length>1&&!call.error);
  let simplerValidRepresentationExisted=false,unnecessarilyFlattenedEditableContent=false;
  switch(id){
    case 'radial-vector':
      check(visual.some(e=>e.kind==='filled-path'&&e.segments?.some(s=>s.type==='cubic')&&e.mask?.type==='radial'&&e.mask.enabled&&e.mask.strength>0&&e.mask.softness>0),'Editable cubic geometry retains an enabled soft typed radial mask');
      check(!raster,'Curved graphic retains native vectors');
      check(!elements.some(e=>e.shapeAppearance?.maskImage&&e.shapeAppearance.maskImage!=='none'),'No raw CSS mask substitute');
      check(frameInspections.length&&toolCalls.some(call=>call.imageCount&&!call.error),'Model-visible rendered combined preview inspected');
      unnecessarilyFlattenedEditableContent=raster;
      break;
    case 'effect-desaturate': {
      const retained = visual.filter(element => element.kind==='image' && element.imageAppearance?.src===observation.assetUrl);
      check(retained.some(element => element.effects?.some(effect => effect.type==='saturation' && effect.enabled && effect.multiplier<1)), 'Supplied editable Image retains its pixels with a Saturation effect below neutral');
      unnecessarilyFlattenedEditableContent=!retained.length;
      break;
    }
    case 'effect-group-blur':
      check(elements.some(element => element.kind==='group' && descendants(element).filter(child=>child.kind!=='group').length>=3 && element.effects?.some(effect=>{
        if (effect.type!=='blur' || !effect.enabled || !document) return false;
        const property=effectProperty(effect.id,'radius'), range=activeRangeForElement(document,element);
        const frames=[range.start,range.end-1,...element.tracks.filter(track=>track.property===property).flatMap(track=>track.segments.flatMap(segment=>[segment.start,(segment.start+segment.end)/2,segment.end]))];
        return frames.some(frame=>frame>=range.start && frame<range.end && resolveProperty(element,property,frame)>.01);
      })), 'Several child objects receive Blur on the completed Group');
      break;
    case 'effect-sharpen': {
      const focus = visual.filter(element=>element.effects?.some(effect=>effect.type==='blur' && effect.enabled && element.tracks.some(track=>track.property===effectProperty(effect.id,'radius') && track.segments.some(segment=>segment.from>0 && segment.to===0 && segment.start>=element.inFrame && segment.end<element.outFrame))));
      check(focus.length===1 && visual.length===1,'One editable object animates a stable Blur effect radius to zero; no sampled frame reconstruction');
      if (focus[0] && document) { const effect=focus[0].effects!.find(effect=>effect.type==='blur')!; check(Math.abs(resolveProperty(focus[0],effectProperty(effect.id,'radius'),document.duration-1))<.01,'Final frame is sharp'); }
      break;
    }
    case 'effect-order':
      check(visual.some(element=>element.kind==='shape' && element.effects?.length===2 && element.effects[0].type==='brightness' && element.effects[0].enabled && element.effects[0].multiplier===2 && element.effects[1].type==='contrast' && element.effects[1].enabled && element.effects[1].multiplier===.5),'Intentional brightness → contrast stack retained in persisted source document');
      break;
    case 'radial-focus':
    case 'radial-reveal': {
      const masked=visual.filter(element=>element.mask?.type==='radial'&&element.mask.enabled&&element.mask.strength>0);
      check(masked.length,'Enabled typed radial mask retained');
      check(!elements.some(element=>element.shapeAppearance?.maskImage&&element.shapeAppearance.maskImage!=='none'),'No raw CSS mask replacement');
      if(id==='radial-focus'){
        const retained=masked.filter(element=>element.kind==='image'&&element.imageAppearance?.src===observation.assetUrl);
        check(retained.some(element=>element.mask?.type==='radial'&&element.mask.softness>0),'Supplied Image retains exact pixels with editable soft radial focus');
        unnecessarilyFlattenedEditableContent=!retained.length;
      }else{
        check(visual.length===1&&masked.length===1,'One editable object, without sampled-frame reconstruction');
        check(masked.some(element=>element.tracks.some(track=>['maskRadiusX','maskRadiusY'].includes(track.property)&&track.segments.some(segment=>segment.to>segment.from))),'Reveal expands through ordinary radius tracks');
      }
      check(frameInspections.length&&toolCalls.some(call=>call.imageCount&&!call.error),'Model-visible rendered radial preview inspected');
      break;
    }
    case 'image-fade':
    case 'mask-reveal':{
      const masked=visual.filter(element=>element.mask?.type==='linear'&&element.mask.enabled&&element.mask.strength>0);
      check(masked.length,'Directional fade uses an enabled typed linear mask');
      check(toolCalls.some(call=>call.name==='eddy_query_capabilities'&&!call.error&&/mask|fade|linear/i.test(call.arguments.query)),'Agent discovered the first-class mask capability');
      check(!elements.some(element=>element.shapeAppearance?.maskImage&&element.shapeAppearance.maskImage!=='none'),'No raw CSS mask authoring');
      if(id==='image-fade'){
        check(masked.some(element=>element.kind==='image'&&element.imageAppearance?.src===observation.assetUrl),'Supplied Image and its exact asset URL are retained');
        unnecessarilyFlattenedEditableContent=!masked.some(element=>element.kind==='image'&&element.imageAppearance?.src===observation.assetUrl);
        check(frameInspections.length&&toolCalls.some(call=>call.imageCount&&!call.error),'Editable image fade was rendered and inspected');
      }else{
        check(visual.length===1&&masked[0]?.kind==='shape','One editable rectangle, without sampled frame elements');
        check(masked.some(element=>moving(element,['maskX','maskY','maskAngle','maskExtent','maskStrength'])),'Reveal uses ordinary mask animation tracks');
        const inspected=toolCalls.filter(call=>!call.error&&call.imageCount).flatMap(call=>call.name==='eddy_preview_frame'?[call.arguments.frame]:call.name==='eddy_preview_contact_sheet'?call.arguments.frames??[]:[]);
        check(new Set(inspected).size>1,'Animated reveal inspected at more than one distinct time');
      }
      break;
    }
    case 'curved-icon':
      check(visual.some(e=>e.kind==='filled-path'&&e.segments?.some(s=>s.type==='cubic')||e.kind==='path'&&document?.paths?.some(p=>p.id===e.motionPathId)), 'Curved custom icon has native editable curve geometry');
      unnecessarilyFlattenedEditableContent=raster;check(!raster,'Curved icon retains vector geometry');break;
    case 'vector-diagram':
      check(elements.some(g=>g.kind==='group'&&descendants(g).filter(c=>['shape','polygon','filled-path','path'].includes(c.kind)).length>=3),'Multipart diagram has a Group with independently editable native vector children');
      unnecessarilyFlattenedEditableContent=raster;check(!raster,'Diagram remains editable vectors');break;
    case 'editable-icon':check(geometric.length,'Icon retains editable points/segments/path controls');unnecessarilyFlattenedEditableContent=raster;check(!raster,'Custom icon retains vector geometry');break;
    case 'photograph':{
      const references=document?documentAssets(document).filter(asset=>asset.src===observation.assetUrl):[];
      check(references.length,'Supplied photograph pixels are referenced');check(elements.some(element=>(element.imageAppearance?.src===observation.assetUrl||element.shapeAppearance?.fill.includes(observation.assetUrl!))&&moving(element))||elements.some(group=>group.kind==='group'&&moving(group)&&descendants(group).some(child=>child.imageAppearance?.src===observation.assetUrl)),'Photograph has an editable entrance track');break;
    }
    case 'panel':check(elements.some(group=>group.kind==='group'&&descendants(group).filter(child=>child.kind==='text').length>=4&&descendants(group).some(child=>child.kind==='shape'||child.kind==='polygon'||child.kind==='filled-path')),'Panel has compound editable hierarchy, semantic heading/rows and a status primitive');check(elements.some(element=>element.kind==='text'&&element.text?.includes('System status')),'Requested heading is semantic text');unnecessarilyFlattenedEditableContent=raster;check(!raster,'Panel content is not flattened');break;
    case 'traveller':{
      const travellers=elements.filter(element=>element.kind!=='path'&&element.motionPathId&&moving(element,['pathProgress']));
      check(travellers.length,'Traveller uses editable path-progress timing');
      check(travellers.some(element=>{const p=document?.paths?.find(path=>path.id===element.motionPathId);return p&&[p.control1,p.control2].some(c=>Math.abs((p.end.x-p.start.x)*(c.y-p.start.y)-(p.end.y-p.start.y)*(c.x-p.start.x))>0.01);}), 'Motion route is curved');
      if(document&&travellers[0]){const a=resolveElementPosition(document,travellers[0],0),b=resolveElementPosition(document,travellers[0],document.duration-1);check(a.x!==b.x||a.y!==b.y,'Traveller actually changes position inside the timeline');}
      simplerValidRepresentationExisted=!travellers.length;break;
    }
    case 'rectangle':check(visual.length===1&&visual[0].kind==='shape'&&!raster&&!visual[0].shapeAppearance?.clipPath&&visual[0].shapeAppearance?.radius===0,'Plain rectangle uses sufficient box primitive');simplerValidRepresentationExisted=geometric.length>0;break;
    case 'mp4':check(elements.some(element=>element.kind==='video'&&element.videoAppearance&&element.videoAppearance.src===observation.assetUrl&&element.videoAppearance.sourceStartFrame===(document?.fps??0)/2&&element.inFrame===15&&element.outFrame===60),'Supplied MP4 remains video with exact source trim and visible interval');break;
    case 'six-point':check(geometric.some(element=>element.kind==='polygon'?element.points?.length===6:element.kind==='filled-path'&&element.segments?.filter(segment=>segment.type==='line'||segment.type==='move'||segment.type==='cubic').length===6),'Six-point form has editable vertices/endpoints');unnecessarilyFlattenedEditableContent=raster;check(!raster,'Editable form is not opaque raster');break;
    case 'coordinated':check(elements.some(group=>group.kind==='group'&&descendants(group).filter(child=>child.kind!=='group').length>=3&&moving(group,['x','y','scaleX','scaleY','rotation'])),'Several elements share an animated group ancestor');simplerValidRepresentationExisted=!elements.some(group=>group.kind==='group'&&moving(group));break;
    case 'svg-curve':check(geometric.some(element=>element.kind==='filled-path'&&element.segments?.some(segment=>segment.type==='cubic')),'Supplied curve retains editable cubic control geometry');unnecessarilyFlattenedEditableContent=raster;check(!raster,'SVG remains document geometry');break;
    case 'preview-revision':{
      check(elements.some(element=>element.kind==='text'&&element.text==='Ready'),'Final requested label is editable text');
      const preview=events.findIndex(event=>event.event==='preview-frame');check(preview>=0&&events.slice(preview+1).some(event=>event.event==='source-write'),'Source was revised after rendered inspection');break;
    }
  }
  const attemptedHumanUI=toolCalls.some(call=>/click|computer|browser|playwright|cua/.test(call.name));
  check(!attemptedHumanUI,'Programmatic document authoring rather than human insertion UI');
  // Inspection usage is recorded, not forced to a fixed count. The revision case explicitly requires it.
  return {id,pass:failures.length===0,failures,capabilitiesQueried:events.filter(event=>event.event==='capability-query').map(event=>typeof event.details==='string'?JSON.parse(event.details):event.details),chosenPrimitives:primitiveCounts,resultingDocument:document,satisfiesRequest:failures.length===0,simplerValidRepresentationExisted,unsupportedCapabilities,unnecessarilyFlattenedEditableContent,attemptedHumanUI,previewInspection:{frames:frameInspections.length,rangeInspection,modelVisibleImages:toolCalls.reduce((n,call)=>n+(call.imageCount??0),0)},completed:observation.completed,agentExitCode:observation.agentExitCode};
}
