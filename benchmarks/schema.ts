import type {HardConstraints, ProjectContext} from '../src/shared/compositionSession';
export {metrics} from '../src/shared/runMetrics';
import type {CompositionDocument} from '../src/editor/document';
export type BenchmarkBrief = {id:string;request:string;tags:string[];hardConstraints?:HardConstraints;brandContext?:ProjectContext['brandContext'];assets?:string[]};
export type RevisionBrief = {id:string;baseline:string;request:string;kind:'local'|'repeated-defect'|'section'|'redesign';scope:{elementIds:string[];from:number;to:number;criterion:string}};
// Structural evidence for collateral-change review, not an automatic visual quality score.
export function revisionChanges(baseline:CompositionDocument,final:CompositionDocument) {
 const before=new Map(baseline.elements.map(e=>[e.id,e])),after=new Map(final.elements.map(e=>[e.id,e]));
 return {
  changedElementIds:[...before.keys()].filter(id=>after.has(id)&&JSON.stringify(before.get(id))!==JSON.stringify(after.get(id))),
  removedElementIds:[...before.keys()].filter(id=>!after.has(id)),addedElementIds:[...after.keys()].filter(id=>!before.has(id)),
  changedDocumentFields:[...new Set([...Object.keys(baseline),...Object.keys(final)])].filter(key=>!['id','sourceRevision','elements'].includes(key)&&JSON.stringify(baseline[key as keyof CompositionDocument])!==JSON.stringify(final[key as keyof CompositionDocument])),
 };
}
