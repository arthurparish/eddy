import { makeBase, makeTransition, type CompositionDocument } from '../src/editor/document';
import { blankDocument } from '../src/shared/compositionSession';
export function syntheticDocument(id='synthetic'):CompositionDocument {
  return {...blankDocument(id,'Synthetic engine fixture'),width:320,height:180,duration:45,elements:[{id:'title',name:'Text',kind:'text',parentId:null,visible:true,locked:false,inFrame:0,outFrame:45,base:makeBase({x:20,y:40,width:280,height:60,fontSize:32}),tracks:[{property:'x',segments:[makeTransition('move',0,30,20,40)]}],text:'Test',textAppearance:{fontFamily:'sans-serif',fontWeight:400,lineHeight:1.2,textAlign:'left',color:'#ffffff',italic:false}}]};
}
