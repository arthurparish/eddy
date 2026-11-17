import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {capabilityCatalogue,capabilityIndex,queryCapabilities,capabilityQueryDescription} from '../src/shared/compositionCapabilities';
import {extractDocumentDeclarations} from '../src/shared/compositionDeclarations.mjs';
import {propertyMeta,makeBase,makeLinearMask,makeRadialMask,canMaskElement,makeTransition,effectMeta,canEffectElement,EFFECT_STACK_LIMIT,EFFECT_SURFACE_DIMENSION,EFFECT_SURFACE_PIXELS,EFFECT_FRAME_BYTES,type ElementKind} from '../src/editor/document';
import {mediaAnalysisDescription} from '../src/shared/mediaCues';
import {transcriptionDescription} from '../src/shared/speechTranscription';
import {blankDocument} from '../src/shared/compositionSession';
import {validateDocument} from '../src/shared/documentValidation';
import {assertWebRenderSupported} from '../src/shared/webRenderSupport';

const source=await readFile('src/editor/document.ts','utf8'),declarations=extractDocumentDeclarations(source);
const file=ts.createSourceFile('document.ts',source,ts.ScriptTarget.Latest,true);
const alias=(name:string)=>file.statements.find((statement):statement is ts.TypeAliasDeclaration=>ts.isTypeAliasDeclaration(statement)&&statement.name.text===name)!;
const literalValues=(type:ts.TypeNode):string[]=>ts.isTemplateLiteralTypeNode(type)?[]:ts.isUnionTypeNode(type)?type.types.flatMap(literalValues):ts.isTypeReferenceNode(type)?literals(type.typeName.getText(file)):[(type as ts.LiteralTypeNode).literal.getText(file).slice(1,-1)];
const literals=(name:string):string[]=>literalValues(alias(name).type);
const fields=(name:string)=>(alias(name).type as ts.TypeLiteralNode).members.map(member=>member.name!.getText(file));
const ids=(query:string)=>queryCapabilities(query,declarations).map(entry=>entry.id);
assert.equal(new Set(capabilityCatalogue.map(entry=>entry.id)).size,capabilityCatalogue.length,'Unique capability IDs');
for(const entry of capabilityCatalogue){
  assert.deepEqual(ids(entry.id),[entry.id],'Exact family filtering: '+entry.id);
  for(const name of [...entry.types,...entry.helpers??[]])assert.ok(declarations[name],entry.id+' stale declaration '+name);
  for(const kind of entry.elementKinds)assert.ok(literals('ElementKind').includes(kind),entry.id+' stale kind '+kind);
  for(const field of entry.editableFields)assert.ok(fields('CompositionElement').includes(field),entry.id+' stale field '+field);
  for(const property of entry.animatableProperties)assert.ok(literals('AnimatableProperty').includes(property),entry.id+' stale property '+property);
  for(const option of entry.representations??[]){
    assert.ok(entry.elementKinds.includes(option.kind));
    assert.equal(option.childContent,option.kind==='group');
    for(const field of option.editableFields)assert.ok(fields('CompositionElement').includes(field));
    if(option.pointEditable)assert.ok(['polygon','filled-path','path'].includes(option.kind));
  }
}
assert.deepEqual([...new Set(capabilityCatalogue.flatMap(entry=>(entry.representations??[]).map(option=>option.kind)))].sort(),literals('ElementKind').sort(),'Every canonical kind has decision-relevant semantics');
assert.deepEqual([...new Set(capabilityCatalogue.flatMap(entry=>entry.animatableProperties))].sort(),Object.keys(propertyMeta).sort(),'All current numeric properties discoverable');
assert.deepEqual([...new Set(capabilityCatalogue.flatMap(entry=>entry.editableFields))].sort(),fields('CompositionElement').sort(),'All canonical element fields accounted for');
assert.deepEqual(Object.keys(makeBase()).sort(),literals('BaseProperty').sort(),'Base defaults and declarations agree');
assert.ok(capabilityIndex.every(entry=>Object.keys(entry).sort().join(',')==='id,summary'));
assert.ok(JSON.stringify(capabilityIndex).length<3000,'Startup index remains compact');
for(const [query,expected] of [
  ['What editable geometry options exist?',['geometry','svg','authoring']],
  ['Which elements can display raster media?',['images','video','media']],
  ['Which primitives support arbitrary outlines?',['geometry','svg']],
  ['What can animate along a path?',['paths']],
  ['Which options retain point-level editability?',['geometry','paths','authoring']],
  ['Can this visual contain child elements?',['grouping']],
  ['Which capability supports a supplied MP4?',['video','media']],
  ['What are the limitations of Polygon vs SVG/path geometry?',['geometry','svg']],
  ['blur glow',['transforms','effects']],
  ['uploaded project media',['media']],
] as const){for(const id of expected)assert.ok(ids(query).includes(id),query+' missing '+id);}
assert.deepEqual(ids('geometry, paths'),['geometry','paths']);
assert.deepEqual(ids(''),capabilityIndex.map(entry=>entry.id));
assert.deepEqual(ids('first-class-layer-mask'),[]);
assert.deepEqual(ids('not-a-capability'),[]);
assert.deepEqual(ids('which can this'),[],'Stop words alone do not disclose the catalogue');
assert.throws(()=>queryCapabilities('x'.repeat(201),declarations),/200/);
assert.throws(()=>queryCapabilities(null as unknown as string,declarations),/200/);
assert.throws(()=>queryCapabilities('geometry',{...declarations,PolygonElement:''}),/Missing document declaration: PolygonElement/);
const masks=queryCapabilities('masks',declarations)[0];
assert.match(masks.summary,/Editable element-local linear/);
assert.doesNotMatch(masks.summary,/baseline|CSS|static/i,'Typed masks are the primary advertised capability');
assert.deepEqual([...masks.animatableProperties].sort(),literals('MaskProperty').sort(),'Mask tracks match canonical declarations');
assert.deepEqual([...masks.elementKinds].sort(),literals('ElementKind').filter(kind=>canMaskElement(kind as ElementKind)).sort(),'Mask targets match the canonical predicate');
for(const helper of masks.helpers!)assert.throws(()=>queryCapabilities('masks',{...declarations,[helper]:''}),/Missing document declaration/,'Removed mask helper must fail discovery');
const maskElement={id:'mask',name:'Mask',parentId:null,visible:true,locked:false,inFrame:0,outFrame:30,base:makeBase(),tracks:[],mask:makeLinearMask(),
  shapeAppearance:{fill:'#ffffff',borderColor:'none',borderWidth:0,radius:0},geometryAppearance:{fill:'#ffffff',stroke:'none',strokeWidth:0,lineJoin:'round',lineCap:'round'},
  points:[{x:0,y:0},{x:100,y:0},{x:100,y:100}],closed:true,segments:[{type:'move',x:0,y:0},{type:'line',x:100,y:0},{type:'line',x:100,y:100},{type:'close'}],
  imageAppearance:{src:'/supplied.png',fit:'contain',radius:0},text:'Mask',textAppearance:{fontFamily:'Arial',color:'#ffffff'}};
for(const kind of literals('ElementKind')){
  const candidate={...blankDocument('mask-target','Mask target'),elements:[{...maskElement,kind}]};
  if(masks.elementKinds.includes(kind as typeof masks.elementKinds[number])){validateDocument(candidate);assertWebRenderSupported(candidate);}
  else assert.throws(()=>validateDocument(candidate),/unsupported element/,'Unadvertised target rejects a typed linear mask: '+kind);
}
for(const property of masks.animatableProperties){
  assert.ok(Object.hasOwn(propertyMeta,property),'Advertised mask track has runtime metadata');
  validateDocument({...blankDocument('mask-track','Mask track'),elements:[{...maskElement,mask:property==='maskExtent'?makeLinearMask():makeRadialMask(),kind:'shape',tracks:[{property,segments:[makeTransition('mask',0,20,1,['maskStrength','maskSoftness'].includes(property)?0.5:20)]}]}]});
}
assert.throws(()=>extractDocumentDeclarations('export type Broken = {'),/./);
const contract=await readFile('agent/composition-contract.md','utf8');
assert.ok(contract.length<2000,'Small startup contract');
for(const expression of [/rendered preview.*visual truth/i,/Media → Insert/,/Insert → SVG/,/Polygon point/,/no DOM or network/,/no raw-SVG parser/,/\[inFrame, outFrame\)/])assert.match(contract,expression);
assert.doesNotMatch(contract,/branching-arrow|hero visual|six-point|qualification|scene recipe/i,'No qualification examples in startup');
const mcp=await readFile('sites-worker/mcp.ts','utf8'),site=await readFile('src/sites/CompositionWorkspace.tsx','utf8');
const effects=queryCapabilities('effects',declarations)[0];
assert.deepEqual(effects.elementKinds.slice().sort(),literals('ElementKind').filter(kind=>canEffectElement(kind as ElementKind)).sort());
const parameters=effects.parameters as Record<string,{parameter:string;neutral:number;range:number[]}>;
assert.deepEqual(Object.keys(parameters).sort(),Object.keys(effectMeta).sort());
for(const [type,meta] of Object.entries(effectMeta))assert.deepEqual(parameters[type],{parameter:meta.parameter,neutral:meta.neutral,range:[meta.min,meta.max],...(type==='blur'?{unit:'px'}:{})});
for(const value of [EFFECT_STACK_LIMIT,EFFECT_SURFACE_DIMENSION,EFFECT_SURFACE_PIXELS])assert.ok(effects.semantics.includes(String(value)));
assert.ok(effects.semantics.includes(String(EFFECT_FRAME_BYTES/1024/1024)+' MiB'));
for(const helper of effects.helpers!)assert.throws(()=>queryCapabilities('effects',{...declarations,[helper]:''}),/Missing document declaration/);
const timing=queryCapabilities('media-timing-analysis',declarations)[0];
assert.deepEqual(timing.interfaces,['Site/MCP: eddy_analyze_media','Site/MCP: eddy_map_media_cues']);
assert.match(timing.semantics,/without user timestamps or document mutation/);assert.match(timing.semantics,/no semantic scene understanding/);
assert.match(mediaAnalysisDescription,/ordinary editable tracks/);
const speech=capabilityCatalogue.find(c=>c.id==='speech-transcription')!;
assert.deepEqual(speech.interfaces,['Site/MCP: eddy_transcribe_media','Site/MCP: eddy_map_media_cues']);
assert.match(speech.semantics,/English-only/);assert.match(speech.semantics,/not exact/);
assert.match(transcriptionDescription,/never uploads media/);
for(const tools of [mcp,site]){
  for(const name of ['read_context','read_source','write_source','build','preview_frame','query_capabilities','complete','analyze_media','map_media_cues'])assert.ok(tools.includes(name));
  assert.ok(tools.includes('mediaAnalysisDescription'));assert.ok(tools.includes('mediaAnalysisProperties'));
  assert.ok(tools.includes('assetDiscoveryDescription'));
  assert.ok(tools.includes('eddy_list_assets')||tools.includes("'list_assets'"));
  assert.ok(tools.includes('capabilityQueryDescription'),'Both real transports share query guidance');
  assert.doesNotMatch(tools,/Always call tool/i);
}
assert.match(mcp,/preview_contact_sheet.*1–12/);
assert.match(site,/preview_playback.*inclusive frames/);
assert.ok(capabilityQueryDescription.includes('element kinds'));
const mask={...blankDocument('limits','Limits'),elements:[{id:'s',name:'S',kind:'shape' as const,parentId:null,visible:true,locked:false,inFrame:0,outFrame:30,base:makeBase(),tracks:[],shapeAppearance:{fill:'#ffffff',borderColor:'none',borderWidth:0,radius:0,maskImage:'linear-gradient(black, transparent)'}}]};
validateDocument(mask);assertWebRenderSupported(mask);
mask.elements[0].shapeAppearance.maskImage='radial-gradient(black, transparent)';
assert.throws(()=>assertWebRenderSupported(mask),/linear-gradient/);
mask.elements[0].shapeAppearance.maskImage='none';
Object.assign(mask.elements[0].shapeAppearance,{clipPath:'url(#other-layer)'});
assert.throws(()=>assertWebRenderSupported(mask),/basic CSS shape/);
console.log('PASS capability registry, exact families, comparative keywords, canonical kinds/properties/fields/declarations, compact contract, real tool descriptions and baseline CSS limits');
