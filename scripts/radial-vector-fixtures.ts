import assert from 'node:assert/strict';
import {makeRadialMask, makeTransition, effectProperty, authorTransition, updateElement, type CompositionDocument} from '../src/editor/document';
import {movePathNode, pathNodes} from '../src/editor/pathGeometry';
import {validateDocument} from '../src/shared/documentValidation';
import {assertWebRenderSupported} from '../src/shared/webRenderSupport';
import {sourceForDocument} from '../src/shared/compositionSession';

type Fixture = {id:string; expectation:string; document:CompositionDocument; frames:number[]; probes:{name:string;x:number;y:number;rgba?:number[]}[]};
export function radialVectorFixtures(imported: Fixture[]): Fixture[] {
  const fixtures: Fixture[] = [];
  const scene = (id:string) => {
    const source = imported.find(f => f.id === 'import-' + id);
    assert.ok(source, 'Missing qualified import ' + id);
    const document = structuredClone(source.document);
    document.elements.forEach(e => {
      if (e.geometryAppearance) e.geometryAppearance = {...e.geometryAppearance,fill:e.geometryAppearance.fill==='none'?'none':'#646464',stroke:e.geometryAppearance.stroke==='none'?'none':'#808080'};
      if (e.shapeAppearance) e.shapeAppearance = {...e.shapeAppearance,fill:'#646464',borderColor:'#808080'};
    });
    return document;
  };
  const add = (id:string, document:CompositionDocument, probes:Fixture['probes']=[], frames=[4]) => {
    validateDocument(document); assertWebRenderSupported(document);
    assert.deepEqual(JSON.parse(JSON.stringify(document)), document);
    assert.deepEqual(JSON.parse(sourceForDocument(document)['baseline.json']), document);
    fixtures.push({id, document, frames, probes, expectation:'Actual compound import retains native editable children and typed local radial coverage; effects finish before masking.'});
  };
  const mixed = scene('mixed'), path = mixed.elements.find(e=>e.kind==='filled-path')!;
  assert.ok(mixed.elements.some(e=>e.kind==='group') && mixed.elements.some(e=>e.kind==='shape') && mixed.elements.some(e=>e.kind==='polygon'));
  const masked = updateElement(mixed,path.id,e=>({...e,mask:{...makeRadialMask(e.base.width,e.base.height),x:80,y:40,radiusX:28,radiusY:23,softness:.4}}));
  assert.deepEqual(masked.elements.find(e=>e.id===path.id)!.segments,path.segments);
  add('integrated-import-path-radial',masked,[{name:'native interior',x:160,y:100,rgba:[100,100,100,255]}]);
  const node=pathNodes(path.segments!).find(n=>n.handle==='c2')!;
  const edited=updateElement(masked,path.id,e=>({...e,segments:movePathNode(e.segments!,node,{x:node.point.x-3,y:node.point.y+2})}));
  assert.deepEqual(edited.elements.find(e=>e.id===path.id)!.mask,masked.elements.find(e=>e.id===path.id)!.mask);
  add('integrated-edited-path-radial',edited);
  const pair=[{id:'gain',type:'brightness' as const,enabled:true,multiplier:2},{id:'contrast',type:'contrast' as const,enabled:true,multiplier:.5}];
  add('integrated-effect-before-radial',updateElement(masked,path.id,e=>({...e,effects:pair})),[{name:'brightness then contrast',x:160,y:100,rgba:[164,164,164,255]}]);
  add('integrated-reversed-effect-before-radial',updateElement(masked,path.id,e=>({...e,effects:[...pair].reverse()})),[{name:'contrast then brightness',x:160,y:100,rgba:[228,228,228,255]}]);
  let animated=updateElement(masked,path.id,e=>({...e,effects:[...pair,{id:'focus',type:'blur',enabled:true,radius:2}]}));
  animated=authorTransition(animated,path.id,effectProperty('focus','radius'),makeTransition('focus',0,8,2,0,[0,0,1,1]));
  animated=authorTransition(animated,path.id,'maskRadiusX',makeTransition('expand',0,8,14,35,[0,0,1,1]));
  add('integrated-effect-radial-animation',animated,[],[0,4,8,11]);
  const polygon=mixed.elements.find(e=>e.kind==='polygon')!;
  add('integrated-import-polygon-radial',updateElement(mixed,polygon.id,e=>({...e,mask:{...makeRadialMask(e.base.width,e.base.height),x:130,y:30,radiusX:25,radiusY:23,softness:.4}})));
  const primitives=scene('primitives'), ellipse=primitives.elements.find(e=>e.shapeAppearance?.ellipse)!;
  add('integrated-import-ellipse-radial',updateElement(primitives,ellipse.id,e=>({...e,mask:makeRadialMask(e.base.width,e.base.height)})));
  const affine=scene('matrix'), affinePath=affine.elements[0];
  add('integrated-affine-interior-radial',updateElement(affine,affinePath.id,e=>({...e,mask:{...makeRadialMask(e.base.width,e.base.height),x:50,y:50,radiusX:30,radiusY:30,softness:.4}})));
  add('integrated-affine-path-radial',updateElement(affine,affinePath.id,e=>({...e,mask:makeRadialMask(e.base.width,e.base.height)})));
  return fixtures;
}
