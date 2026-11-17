import { blankDocument } from '../src/shared/compositionSession';
import { makeBase,makePerspective,makeLinearMask,makeRadialMask,perspectiveFromPlane,perspectivePropertyFields,makeTransition,type CompositionElement,type CompositionDocument,type ElementPerspective } from '../src/editor/document';
export function perspectiveFixtures() {
  const element=(id:string,kind:CompositionElement['kind'],base={},parentId:string|null=null):CompositionElement=>({id,name:id,kind,parentId,visible:true,locked:false,inFrame:0,outFrame:12,base:makeBase({width:180,height:140,...base}),tracks:[]});
  const shape=(id:string,base={},parentId:string|null=null,fill='#d0e4ed'):CompositionElement=>({...element(id,'shape',base,parentId),shapeAppearance:{fill,borderColor:'transparent',borderWidth:0,radius:0}});
  const image=():CompositionElement=>({...element('plane','image',{x:60,y:45}),imageAppearance:{src:'/effects-image.png',fit:'cover',radius:0}});
  const group=():CompositionElement[]=>[element('plane','group',{x:60,y:45}),shape('chrome',{height:30},'plane','#274254'),shape('content',{y:30,height:110},'plane','#d0e4ed'),{...element('screenshot','image',{x:12,y:40,width:156,height:88},'plane'),imageAppearance:{src:'/effects-image.png',fit:'cover',radius:0}},shape('card',{x:20,y:70,width:40,height:50},'plane','#eee7c3'),{...element('label','text',{x:12,y:4,width:130,height:20,fontSize:12},'plane'),text:'Editable plane',textAppearance:{fontFamily:'Arial',fontWeight:400,lineHeight:1.1,textAlign:'left',color:'#fff',italic:false}},{...element('accent','filled-path',{x:155,y:7,width:15,height:15},'plane'),segments:[{type:'move',x:0,y:0},{type:'line',x:15,y:7},{type:'line',x:0,y:15},{type:'close'}],geometryAppearance:{fill:'#63e6d7',stroke:'none',strokeWidth:0,lineJoin:'round',lineCap:'round'}}];
  const q=(points:number[][]):ElementPerspective=>({enabled:true,topLeft:{x:points[0][0],y:points[0][1]},topRight:{x:points[1][0],y:points[1][1]},bottomRight:{x:points[2][0],y:points[2][1]},bottomLeft:{x:points[3][0],y:points[3][1]}});
  const quads={identity:makePerspective(180,140),affine:q([[0,10],[180,0],[205,130],[25,140]]),left:q([[0,0],[180,22],[180,115],[0,140]]),right:q([[0,22],[180,0],[180,140],[0,115]]),strong:q([[15,20],[125,0],[180,140],[0,110]]),trapezoid:q([[25,0],[155,0],[180,140],[0,140]]),vertical:q([[0,20],[180,0],[180,140],[0,120]]),horizontal:q([[0,0],[180,0],[145,140],[35,140]])};
  const fixtures:{id:string;expectation:string;document:CompositionDocument;frames:number[];probes:{name:string;x:number;y:number;rgba?:number[]}[]}[]=[];
  const add=(id:string,elements:CompositionElement[],frames=[4],probes:{name:string;x:number;y:number;rgba?:number[]}[]=[])=>fixtures.push({id,expectation:'True projective mapping after completed local content/effects/masks and before ordinary motion/opacity/blend; source children retain their coordinates.',document:{...blankDocument(id,id),width:320,height:240,duration:12,fps:30,background:'#18232d',elements},frames,probes});
  const targets=(kind:'image'|'group',quad=quads.right)=> (kind==='image'?[image()]:group()).map(e=>e.id==='plane'?{...e,perspective:structuredClone(quad)}:e);
  for(const kind of ['image','group'] as const) {
    for(const [geometry,quad] of Object.entries(quads))add(kind+'-'+geometry,targets(kind,quad));
    for(const combination of ['opacity','effect','blur','linear','radial','blend','parent','ordinary-motion'] as const) {
      let elements=targets(kind);
      const target=elements[0];
      if(combination==='opacity')target.base.opacity=.5;
      if(combination==='effect')target.effects=[{id:'colour',type:'brightness',enabled:true,multiplier:.7}];
      if(combination==='blur')target.effects=[{id:'soft',type:'blur',enabled:true,radius:2}];
      if(combination==='linear'||combination==='radial') {
        const masked=kind==='image'?target:elements.find(e=>e.id==='screenshot')!;
        masked.mask=combination==='linear'?makeLinearMask(masked.base.width,masked.base.height):makeRadialMask(masked.base.width,masked.base.height);
      }
      if(combination==='blend'){target.blendMode='multiply';elements.unshift(shape('backdrop',{x:20,y:20,width:280,height:200},null,'#95ab99'));}
      if(combination==='parent'){target.parentId='parent';elements.unshift(element('parent','group',{x:6,y:4,width:300,height:220,rotation:-6,scaleX:.9,scaleY:.9}));}
      if(combination==='ordinary-motion')target.tracks=[{property:'x',segments:[makeTransition('move',0,10,60,75,[0,0,1,1])]},{property:'rotation',segments:[makeTransition('turn',0,10,-4,8,[0,0,1,1])]},{property:'scaleX',segments:[makeTransition('scale',0,10,.9,1.1,[0,0,1,1])]}];
      add(kind+'-'+combination,elements,combination==='ordinary-motion'?[0,4,9]:[4]);
    }
    for(const animation of ['one-corner','four-corner','mask-effect']) {
      const elements=targets(kind,quads.identity),target=elements[0];
      if(animation==='one-corner')target.tracks=[{property:'perspectiveTopRightX',segments:[makeTransition('corner',0,10,180,155,[0,0,1,1])]}];
      if(animation==='four-corner'){const end=perspectiveFromPlane(180,140,{yaw:28,pitch:-10,distance:500});target.tracks=(Object.entries(perspectivePropertyFields)).map(([property,[corner,axis]],index)=>({property:property as keyof typeof perspectivePropertyFields,segments:[makeTransition('corner'+index,0,10,target.perspective![corner][axis],end[corner][axis],[0,0,1,1])]}));}
      if(animation==='mask-effect'){const masked=kind==='image'?target:elements.find(e=>e.id==='screenshot')!;masked.mask=makeRadialMask(masked.base.width,masked.base.height);masked.tracks=[{property:'maskRadiusX',segments:[makeTransition('mask',0,10,30,75,[0,0,1,1])]}];target.effects=[{id:'colour',type:'brightness',enabled:true,multiplier:1}];target.tracks.push({property:'effect:colour:multiplier',segments:[makeTransition('effect',0,10,1,.7,[0,0,1,1])]});}
      if(kind==='group')elements.find(e=>e.id==='card')!.tracks=[{property:'x',segments:[makeTransition('rail',0,10,20,65,[0,0,1,1])]}];
      add(kind+'-'+animation,elements,[0,4,9]);
    }
  }
  const nested=targets('group');nested[0].parentId='outer';add('nested-perspective-groups',[{...element('outer','group',{x:5,y:4,width:300,height:220}),perspective:perspectiveFromPlane(300,220,{yaw:-12,pitch:5,distance:1200})},...nested],[4,9]);
  const inside=targets('group');inside[0].parentId='outer';add('ordinary-group-in-plane',[{...element('outer','group',{x:5,y:4,width:300,height:220}),perspective:perspectiveFromPlane(300,220,{yaw:12,distance:900})},...inside.map(e=>e.id==='plane'?{...e,perspective:undefined}:e)]);
  add('completed-group-alpha',[{...element('plane','group',{x:60,y:45,opacity:.5}),perspective:quads.right},shape('first',{width:140,height:140},'plane','#fff'),shape('second',{x:40,width:140,height:140},'plane','#fff')],[4],[{name:'Completed overlapping children alpha once',x:150,y:110,rgba:[255,255,255,128]}]);
  const showcase=targets('group',quads.identity);
  const screenshot=showcase.find(e=>e.id==='screenshot')!;screenshot.base.height=48;
  showcase.splice(showcase.findIndex(e=>e.id==='card'),1);
  showcase.push({...element('rail','group',{x:10,y:96,width:160,height:35},'plane'),tracks:[{property:'x',segments:[makeTransition('scroll',0,10,10,18,[0,0,1,1])]}]},...['A','B','C'].flatMap((label,index)=>[shape('product-'+label,{x:index*50,width:42,height:30},'rail','#d4d9df'),{...element('product-label-'+label,'text',{x:index*50+4,y:6,width:35,height:15,fontSize:9},'rail'),text:'Card '+label,textAppearance:{fontFamily:'Arial',fontWeight:400,lineHeight:1.1,textAlign:'left',color:'#273442',italic:false}}]));
  const settle=perspectiveFromPlane(180,140,{yaw:25,pitch:-8,distance:650});
  showcase[0].tracks=Object.entries(perspectivePropertyFields).map(([property,[corner,axis]],index)=>({property:property as keyof typeof perspectivePropertyFields,segments:[makeTransition('settle-'+index,0,10,quads.identity[corner][axis],settle[corner][axis],[.2,.7,.3,1])]}));
  add('showcase-plane-settle',showcase,[0,4,9]);
  add('image-enlargement',[{...image(),base:makeBase({x:25,y:25,width:120,height:90}),perspective:q([[0,5],[255,0],[240,175],[15,160]])}]);
  add('image-minification',[{...image(),perspective:q([[0,5],[85,0],[80,65],[5,60]])}]);
  add('image-oblique-sampling',[{...image(),perspective:q([[0,30],[180,0],[175,35],[5,65]])}]);
  return fixtures;
}
