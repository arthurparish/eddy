import { blankDocument } from '../src/shared/compositionSession';
import { makeBase, makeSpring, makeSpringTransition, makeTextAnimation, makePerspective, type CompositionElement, type CompositionDocument } from '../src/editor/document';

export const typographyTarget = (): CompositionElement => ({
  id:'title',name:'Animated title',kind:'text',parentId:null,visible:true,locked:false,inFrame:0,outFrame:12,
  base:makeBase({x:30,y:45,width:260,height:140,fontSize:34}),tracks:[],text:'Make motion editable',
  textAppearance:{fontFamily:'Arial',fontWeight:400,lineHeight:1.2,textAlign:'center',color:'#b0b0b0',italic:false},
});
export function motionTypographyFixtures() {
  const fixtures: {id:string;expectation:string;document:CompositionDocument;frames:number[];probes:never[]}[]=[];
  const add=(id:string,elements:CompositionElement[],frames=[2,5,10])=>fixtures.push({id,expectation:'Editable deterministic motion matches preview, PNG and encoder input.',document:{...blankDocument(id,id),width:320,height:240,duration:12,background:'#000000',elements},frames,probes:[]});
  const text=typographyTarget();
  for(const unit of ['word','character','line'] as const) add('text-stagger-'+unit,[{...text,text:unit==='line'?'First line\nSecond line':unit==='character'?'A e\u0301 👩‍💻':'Make motion editable',textAnimation:{...makeTextAnimation(),unit,duration:4,stagger:1,easing:makeSpring(0.3),fromY:14}}]);
  add('text-typewriter',[{...text,text:'A e\u0301 👩‍💻',textAnimation:{...makeTextAnimation('typewriter'),unit:'character',duration:8}}]);
  add('text-counter',[{...text,textAnimation:{...makeTextAnimation('counter'),duration:8,counter:{from:10,to:90,decimals:1,prefix:'$',suffix:'k'}}}]);
  add('text-cues',[{...text,textCues:[{frame:4,text:'Changed copy'},{frame:8,text:'Still editable'}]}]);
  add('text-tracking',[{...text,text:'Layout wraps\nwith tracking',textAnimation:{...makeTextAnimation(),duration:4,stagger:1},tracks:[{property:'letterSpacing',segments:[makeSpringTransition('tracking',0,10,0,3)]}]}]);
  const group:CompositionElement={...text,id:'group',kind:'group',text:undefined,textAppearance:undefined,base:makeBase({x:10,y:10,width:300,height:220,scaleX:0.9,scaleY:0.9,rotation:5}),tracks:[]};
  add('text-parent-effects',[group,{...text,parentId:'group',textAnimation:{...makeTextAnimation(),duration:4,stagger:1},effects:[{id:'light',type:'brightness',enabled:true,multiplier:0.9}]}]);
  add('text-projected-group',[{...group,perspective:{...makePerspective(300,220),topLeft:{x:15,y:10}}},{...text,parentId:'group',textAnimation:{...makeTextAnimation(),duration:4,stagger:1}}]);
  const video:CompositionElement={...text,id:'video',kind:'video',text:undefined,textAppearance:undefined,base:makeBase({x:40,y:40,width:240,height:160}),videoAppearance:{src:'/source.mp4',fit:'cover',radius:0,sourceStartFrame:28},tracks:[]};
  add('text-over-video',[video,{...text,text:'MOTION',base:makeBase({x:30,y:60,width:260,height:100,fontSize:34}),textAnimation:{...makeTextAnimation(),duration:4,stagger:1}}],[1,4,9]);
  const shape:CompositionElement={...text,id:'shape',kind:'shape',text:undefined,textAppearance:undefined,base:makeBase({x:40,y:70,width:80,height:80}),shapeAppearance:{fill:'#a0a0a0',borderColor:'none',borderWidth:0,radius:0},tracks:[]};
  for(const [name,spring] of [['under',makeSpring(.6)],['critical',makeSpring(0)],['over',{...makeSpring(0),damping:40}]] as const) add('spring-'+name,[{...shape,tracks:[{property:'x',segments:[makeSpringTransition('spring',0,10,30,170,spring)]}]}]);
  return fixtures;
}
