import { blankDocument } from '../src/shared/compositionSession';
import { makeBase, effectProperty, makeLinearMask, makeTransition, type CompositionElement } from '../src/editor/document';

export function effectsFixtures() {
  const target = (kind: CompositionElement['kind'] = 'shape'): CompositionElement => ({
    id:'target', name:'Effects target', kind, parentId:null, visible:true, locked:false, inFrame:0, outFrame:12,
    base:makeBase({x:50,y:45,width:180,height:140,fontSize:32}), tracks:[],
    ...(kind==='shape' ? {shapeAppearance:{fill:'#646464',borderColor:'none',borderWidth:0,radius:0}} : {}),
    ...(kind==='image' ? {imageAppearance:{src:'/effects-image.png',fit:'cover',radius:0}} : {}),
    ...(kind==='text' ? {text:'EFFECTS 42',textAppearance:{fontFamily:'Arial',fontWeight:400,lineHeight:1.2,textAlign:'left',color:'#808080',italic:false}} : {}),
    ...(['polygon','filled-path'].includes(kind) ? {geometryAppearance:{fill:'#808080',stroke:'#b0b0b0',strokeWidth:2,lineJoin:'round',lineCap:'round'}} : {}),
    ...(kind==='polygon' ? {closed:true,points:[{x:0,y:140},{x:90,y:0},{x:180,y:140}]} : {}),
    ...(kind==='filled-path' ? {segments:[{type:'move',x:0,y:140},{type:'cubic',c1x:0,c1y:0,c2x:180,c2y:0,x:180,y:140},{type:'close'}]} : {}),
  } as CompositionElement);
  const fixtures: {id:string;expectation:string;document:ReturnType<typeof blankDocument>;frames:number[];probes:{name:string;x:number;y:number;rgba?:number[]}[]}[] = [];
  const add = (id:string, expectation:string, elements:CompositionElement[], frames=[4], rgba?:number[]) => fixtures.push({id,expectation,frames,probes:rgba?[{name:'analytic interior',x:130,y:110,rgba}]:[],document:{...blankDocument(id,id),width:320,height:240,duration:12,fps:30,background:'#000000',elements}});
  const withEffects = (effects:CompositionElement['effects'], kind:CompositionElement['kind']='shape') => ({...target(kind),effects});
  add('effect-blur','Gaussian blur of completed shape; expanded alpha edge.',[withEffects([{id:'focus',type:'blur',enabled:true,radius:6}])]);
  add('effect-brightness','100 grey multiplied by 2.',[withEffects([{id:'gain',type:'brightness',enabled:true,multiplier:2}])],[4],[200,200,200,255]);
  add('effect-contrast','100 grey compressed around 127.5 by .5.',[withEffects([{id:'contrast',type:'contrast',enabled:true,multiplier:.5}])],[4],[114,114,114,255]);
  const red = {...target(),shapeAppearance:{...target().shapeAppearance!,fill:'#ff0000'}};
  add('effect-saturation','Red desaturated to luminance, keeping editable source.',[{...red,effects:[{id:'saturation',type:'saturation',enabled:true,multiplier:0}]}],[4],[54,54,54,255]);
  add('effect-hue','Red hue rotates by 90 degrees.',[{...red,effects:[{id:'hue',type:'hue-rotate',enabled:true,degrees:90}]}],[4],[0,91,0,255]);
  const pair:NonNullable<CompositionElement['effects']>=[{id:'gain',type:'brightness',enabled:true,multiplier:2},{id:'contrast',type:'contrast',enabled:true,multiplier:.5}];
  add('effect-order-ab','Brightness then contrast: analytic grey 164.',[withEffects(pair)],[4],[164,164,164,255]);
  add('effect-order-ba','Contrast then brightness: analytic grey 228; same IDs, reordered array.',[withEffects([...pair].reverse())],[4],[228,228,228,255]);
  add('effect-three','Three ordered effects: brightness, contrast, blur.',[withEffects([...pair,{id:'focus',type:'blur',enabled:true,radius:4}])]);
  add('effect-disabled','Disabled brightness retains record and contributes no processing.',[withEffects([{...pair[0],enabled:false},pair[1]])],[4],[114,114,114,255]);
  for(const kind of ['polygon','filled-path','text','image'] as const) add('effect-target-'+kind,`Completed ${kind} receives blur and saturation.`,[withEffects([{id:'focus',type:'blur',enabled:true,radius:3},{id:'colour',type:'saturation',enabled:true,multiplier:0}],kind)]);
  const group = {...target('group'),id:'group',base:makeBase({x:20,y:20,width:260,height:180})};
  const children = [0,1].map(i=>({...target(),id:'child'+i,parentId:'group',base:makeBase({x:30+i*60,y:30+i*20,width:120,height:100}),shapeAppearance:{...target().shapeAppearance!,fill:i?'#c0c0c0':'#808080'}}));
  add('effect-group','Blur the completed overlapping child composite once.',[{...group,effects:[{id:'focus',type:'blur',enabled:true,radius:8}]},...children]);
  add('effect-group-seam','Abutting children blur as one solid composite: no independent child seam.',[{...group,effects:[{id:'focus',type:'blur',enabled:true,radius:6}]},...children.map((child,i)=>({...child,base:makeBase({x:30+i*90,y:30,width:90,height:100}),shapeAppearance:{...child.shapeAppearance!,fill:'#ffffff'}}))],[4],[255,255,255,255]);
  add('effect-child-parent','Effected child composes under parent opacity once.',[{...group,base:{...group.base,opacity:.5}},...children.map(child=>({...child,effects:pair}))]);
  add('effect-opacity','Ordered processing then element opacity .5.',[{...withEffects(pair),base:{...target().base,opacity:.5}}],[4],[164,164,164,128]);
  for (const inverted of [false,true]) add(inverted?'effect-mask-inverted':'effect-mask-linear','Legacy/effects then local linear alpha and own opacity.',[{...withEffects([{id:'focus',type:'blur',enabled:true,radius:5},pair[0]]),mask:{...makeLinearMask(180,140),inverted}}]);
  add('effect-mask-parent-opacity','Child stack then mask then own .5 then parent .5.',[{...group,base:{...group.base,opacity:.5}},{...withEffects(pair),parentId:'group',base:{...target().base,opacity:.5},mask:makeLinearMask(180,140)}]);
  add('effect-mask-animation','Animated mask stays its own track after effect processing.',[{...withEffects(pair),mask:makeLinearMask(180,140),tracks:[{property:'maskStrength',segments:[makeTransition('mask-animation',0,10,0,1,[0,0,1,1])]}]}],[0,5,10]);
  add('effect-nested-groups','Inner completed blur then outer brightness.',[{...group,id:'outer',effects:[pair[0]]},{...group,parentId:'outer',base:makeBase({width:240,height:160}),effects:[{id:'focus',type:'blur',enabled:true,radius:5}]},...children]);
  const animated = {...withEffects([{id:'focus',type:'blur',enabled:true,radius:8},pair[0]]),tracks:[{property:effectProperty('focus','radius'),segments:[makeTransition('sharp',0,10,8,0,[0,0,1,1])]},{property:effectProperty('gain','multiplier'),segments:[makeTransition('gain-animation',0,10,1,2,[0,0,1,1])]}]};
  add('effect-animation','Stable blur ID and brightness ID animate with existing easing.',[animated],[0,5,10]);
  add('effect-animation-reordered','Same animation tracks retain ID ownership after reorder.',[{...animated,effects:[...animated.effects!].reverse()}],[0,5,10]);
  add('effect-legacy','Legacy blur/glow/reveal retained before the new brightness stack.',[{...withEffects(pair),base:makeBase({...target().base,blur:2,glow:3,reveal:.8})}]);
  return fixtures;
}
