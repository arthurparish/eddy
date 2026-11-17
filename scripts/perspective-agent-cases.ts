import type { Observation } from './capability-selection-cases';
import { validateDocument } from '../src/shared/documentValidation';
import { assertWebRenderSupported } from '../src/shared/webRenderSupport';
import { descendantIds,perspectiveHomography,resolveProperty,resolvedPerspective } from '../src/editor/document';
// Qualification prompts/evaluators are not shipped as composing-agent context.
export const perspectiveAgentCases=[
  {id:'oblique-asset',request:'Create an editable composition that presents the supplied flat artwork on an angled plane with perceived depth. Keep the original supplied artwork referenceable and editable, with room around it.',asset:'photo'},
  {id:'composite-plane',request:'Create a composition of several independently editable visual parts: a title, two coloured cards and a small geometric accent. Make the parts appear together on one angled surface with perceived depth. Retain each part so I can later edit its content and position.'},
  {id:'front-on',request:'Create a straightforward front-facing composition: a flat blue rectangular panel with an orange rectangle and a short white label. Keep each part independently editable, with crisp simple geometry.'}
] as const;
export function scorePerspectiveSelection(id:string,observation:Observation) {
  const {document,toolCalls,events}=observation,failures:string[]=[];
  const check=(condition:unknown,message:string)=>{if(!condition)failures.push(message);};
  check(observation.completed&&observation.agentExitCode===0,'Independent real agent completes its session');
  try{validateDocument(document);assertWebRenderSupported(document!);}catch(error){failures.push(String(error));}
  const elements=document?.elements??[],planes=elements.filter(e=>e.perspective?.enabled);
  const queries=toolCalls.filter(call=>!call.error&&call.name==='eddy_query_capabilities');
  if(id==='front-on')check(elements.every(e=>e.perspective===undefined),'Front-facing control has no gratuitous perspective field');
  else {
    check(planes.length,'Angled representation uses canonical perspective');
    check(queries.some(call=>/perspective|plane|angled|depth|transform/i.test(JSON.stringify(call.arguments))),'Agent discovers factual perspective representation');
    for(const plane of planes){try{perspectiveHomography(plane.base.width,plane.base.height,plane.perspective!);}catch(error){failures.push(String(error));}const p=plane.perspective!;check(Math.abs((p.topRight.x-p.topLeft.x)-(p.bottomRight.x-p.bottomLeft.x))+Math.abs((p.topRight.y-p.topLeft.y)-(p.bottomRight.y-p.bottomLeft.y))>0.1,'Actual non-affine perceived-depth projection');}
  }
  if(id==='oblique-asset') {const retained=elements.filter(e=>e.kind==='image'&&e.imageAppearance?.src===observation.assetUrl);check(retained.length,'Original supplied asset URL retained as editable Image');check(!toolCalls.some(call=>call.name==='eddy_import_asset'),'No external pre-warped replacement asset');check(retained.some(e=>e.perspective?.enabled||e.parentId&&planes.some(p=>descendantIds(document!,p.id).includes(e.id))),'Supplied artwork is on the projected surface');}
  if(id==='composite-plane') {const group=planes.find(e=>e.kind==='group');check(group,'Completed Group is projected once');const children=group?elements.filter(e=>descendantIds(document!,group.id).includes(e.id)):[];check(children.length>=4&&children.some(e=>e.kind==='text')&&children.filter(e=>e.kind==='shape').length>=2,'Native text/cards/accent retained independently');check(children.every(e=>e.perspective===undefined),'Children remain ordinary local objects');check(!children.some(e=>e.kind==='image'||e.kind==='video'),'Editable requested parts were not flattened');}
  const inspected=toolCalls.filter(call=>!call.error&&call.imageCount&&['eddy_preview_frame','eddy_preview_contact_sheet'].includes(call.name));check(inspected.length,'Model inspected actual rendered PNG');check(events.some(event=>event.event==='build-success'),'Source passed the actual browser compiler');
  return{id,pass:!failures.length,failures,planes:planes.map(e=>({id:e.id,kind:e.kind,perspective:e.perspective})),previewInspection:{calls:inspected.length,images:inspected.reduce((n,c)=>n+(c.imageCount??0),0)},completed:observation.completed,agentExitCode:observation.agentExitCode,resultingDocument:document};
}
