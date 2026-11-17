import {makeBase, makeTransition, type CompositionDocument, type CompositionElement} from '../../src/editor/document';

// Fixed, newly authored monochrome construction studies. No random values or external assets.
const shape = (id:string,x:number,y:number,width:number,height:number,start=0,end=180,fill='#303030'):CompositionElement => ({
 id,name:id,kind:'shape',parentId:null,visible:true,locked:false,inFrame:start,outFrame:end,
 base:makeBase({x,y,width,height}),shapeAppearance:{fill,borderColor:'transparent',borderWidth:0,radius:0},tracks:[],
});
const document = (id:string,duration:number,elements:CompositionElement[]):CompositionDocument => ({
 version:1,sourceRevision:0,id:'revision-'+id,name:'Neutral '+id,presetName:'Neutral '+id,
 width:800,height:450,frameOriginX:0,frameOriginY:0,fps:30,duration,background:'#f5f5f2',paths:[],elements,
});
const block = (id:string,x:number,start:number,end:number):CompositionElement => ({
 ...shape(id,x,193,64,64,start,end),
 tracks:[{property:'opacity',segments:[makeTransition(id+'-appear',start,start+15,0,1)]}],
});
export const revisionBaselines:Record<string,CompositionDocument> = {
 'local-alignment':document('local-alignment',180,[
  shape('guide',120,219,560,2,0,180,'#999999'),
  shape('left',176,188,64,64),shape('middle',368,200,64,64),shape('right',560,188,64,64),
 ]),
 'repeated-alignment':document('repeated-alignment',180,[80,170,260,350].flatMap((y,index)=>[
  shape('guide-'+index,160,y-1,480,2,0,180,'#999999'),
  shape('marker-'+index,380,y-6,40,40),
 ])),
 'middle-sequence':document('middle-sequence',270,[
  {...block('opening',144,0,90),tracks:[{property:'x',segments:[makeTransition('opening-move',0,70,144,208)]}]},
  ...[176,368,560].map((x,index)=>block('middle-'+index,x,90,180)),
  block('ending-left',272,180,270),block('ending-right',464,180,270),
 ]),
 'later-redesign':document('later-redesign',240,[
  ...[176,368,560].map((x,index)=>block('opening-'+index,x,0,120)),
  ...[176,368,560].map((x,index)=>block('later-'+index,x,120,240)),
 ]),
};
