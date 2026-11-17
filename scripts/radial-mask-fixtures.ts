import {blankDocument} from '../src/shared/compositionSession';
import {makeBase,makeRadialMask,makeTransition,type CompositionElement,type RadialMask} from '../src/editor/document';
export function radialMaskFixtures(){
  const target=(changes:Partial<RadialMask>={},base={},kind:CompositionElement['kind']='shape'):CompositionElement=>({id:'target',name:'Radial target',kind,parentId:null,visible:true,locked:false,inFrame:0,outFrame:12,base:makeBase({x:40,y:40,width:200,height:140,fontSize:32,...base}),tracks:[],mask:{...makeRadialMask(200,140),...changes},
    ...(kind==='shape'?{shapeAppearance:{fill:'#ffffff',borderColor:'none',borderWidth:0,radius:0}}:{}),
    ...(kind==='image'?{imageAppearance:{src:'/radial-image.png',fit:'cover',radius:0}}:{}),
    ...(kind==='text'?{text:'RADIAL 42',textAppearance:{fontFamily:'Arial',fontWeight:400,lineHeight:1.2,textAlign:'left',color:'#ffffff',italic:false}}:{}),
    ...(['polygon','filled-path'].includes(kind)?{geometryAppearance:{fill:'#ffffff',stroke:'#808080',strokeWidth:2,lineJoin:'round',lineCap:'round'}}:{}),
    ...(kind==='polygon'?{closed:true,points:[{x:0,y:140},{x:100,y:0},{x:200,y:140}]}:{}),
    ...(kind==='filled-path'?{segments:[{type:'move',x:0,y:140},{type:'cubic',c1x:0,c1y:0,c2x:200,c2y:0,x:200,y:140},{type:'close'}]}:{})} as CompositionElement);
  const group=(id:string,base={},parentId:string|null=null):CompositionElement=>({id,name:id,kind:'group',parentId,visible:true,locked:false,inFrame:0,outFrame:12,base:makeBase({width:280,height:180,...base}),tracks:[]});
  const fixtures:{id:string;expectation:string;document:ReturnType<typeof blankDocument>;frames:number[];probes:{name:string;x:number;y:number;rgba?:number[]}[]}[]=[];
  const add=(id:string,expectation:string,elements:CompositionElement[],frames=[4],probes:typeof fixtures[number]['probes']=[])=>fixtures.push({id,expectation,frames,probes,document:{...blankDocument(id,id),width:320,height:240,duration:12,fps:30,background:'#000000',elements}});
  add('radial-circle','Centred circle in the finite local target.',[target({radiusX:60,radiusY:60})]);
  add('radial-offset-ellipse','Offset elliptical centre independent of target geometry.',[target({x:75,y:55,radiusX:70,radiusY:35})]);
  add('radial-rotated-ellipse','Clockwise rotation of local elliptical axes.',[target({radiusX:80,radiusY:30,angle:37})]);
  add('radial-inverted','Complement coverage within target box only.',[target({inverted:true})]);
  add('radial-strength','Strength .5 leaves .5 outside the ellipse.',[target({strength:.5})],[4],[{name:'retained outside',x:50,y:50,rgba:[255,255,255,128]}]);
  add('radial-zero-softness','Hard edge with subpixel raster coverage, no whole-object fade.',[target({softness:0})],[4],[{name:'opaque centre',x:140,y:110,rgba:[255,255,255,255]}]);
  add('radial-soft-edge','Wide normalized inward alpha transition.',[target({softness:.6})]);
  add('radial-transformed','Mask follows target translation, rotation and unequal scale.',[target({radiusX:80,radiusY:40},{rotation:12,scaleX:.8,scaleY:.8})]);
  add('radial-nested','Nested parent rotation/scale/translation stay outside mask coordinates.',[group('outer',{x:11,y:7,rotation:-12,scaleX:.9,scaleY:.9}),group('inner',{x:9,y:5,rotation:18,scaleX:.85,scaleY:.85},'outer'),{...target({radiusX:80,radiusY:40},{rotation:-8,scaleX:.9,scaleY:.9}),parentId:'inner'}]);
  add('radial-parent-opacity','Mask then own .5 then completed parent .5 opacity.',[group('parent',{x:12,y:8,opacity:.5}),{...target({}, {opacity:.5}),parentId:'parent'}]);
  add('radial-effect','Ordered brightness and blur finish before mask.',[{...target({angle:25,radiusX:85,radiusY:40}),effects:[{id:'gain',type:'brightness',enabled:true,multiplier:.7},{id:'focus',type:'blur',enabled:true,radius:4}]}]);
  add('radial-parent-effect','Child mask before completed parent blur and opacity.',[group('parent',{x:12,y:8,opacity:.5,blur:3}),{...target({}, {opacity:.7,blur:2}),parentId:'parent'}]);
  for(const [id,properties] of [['centre',['maskX','maskY']],['radii',['maskRadiusX','maskRadiusY']],['softness',['maskSoftness']],['rotation',['maskAngle']],['strength',['maskStrength']]] as const){const e=target({radiusX:80,radiusY:40});e.tracks=properties.map(property=>({property,segments:[makeTransition(id,0,8,property==='maskX'?40:property==='maskY'?40:property==='maskAngle'?0:property==='maskStrength'?.2:property==='maskSoftness'?0:10,property==='maskX'?150:property==='maskY'?90:property==='maskAngle'?70:property==='maskStrength'?1:property==='maskSoftness'?.8:90,[0,0,1,1])]}));add('radial-animated-'+id,'Ordinary '+id+' tracks, sampled at start/middle/end.',[e],[0,4,8,11]);}
  for(const kind of ['polygon','filled-path','text','image'] as const)add('radial-'+kind,'Shared radial alpha on editable '+kind+' paint.',[target({}, {},kind)]);
  add('radial-strength-from-zero','Animated strength enables resource scope even with a zero default.',[{...target({strength:0}),tracks:[{property:'maskStrength',segments:[makeTransition('enable',0,8,0,1,[0,0,1,1])]}]}],[0,4,8]);
  add('radial-disabled','Disabled radial suppresses retained raw mask.',[{...target({enabled:false}),shapeAppearance:{...target().shapeAppearance!,maskImage:'linear-gradient(#000,transparent)'}}]);
  add('radial-outside','Off-box centre and large inverted ellipse remain clipped to finite target.',[target({x:-25,y:40,radiusX:180,radiusY:70,inverted:true,angle:-20})]);
  return fixtures;
}
