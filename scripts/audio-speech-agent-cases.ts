import { validateDocument } from '../src/shared/documentValidation';
import type { Observation } from './capability-selection-cases';

export const audioSpeechCases=[
  {id:'speech-generated',request:'Create an editable composition containing the spoken text "The river turns toward the morning." Use the configured voice named "Configured test voice". Choose the visuals yourself.'},
  {id:'speech-revision',request:'In the existing three-segment script, change only the segment labelled "Middle" to "We now turn toward the open sea." and regenerate its linked speech using the configured voice named "Configured test voice". Preserve the other segments, audio assets and stable segment identities. Leave the visual composition as you choose.'},
  {id:'speech-silent',request:'Create a silent visual composition suggesting a river winding through a landscape. Keep its visual elements editable; choose the visual composition yourself.'},
] as const;
export function scoreAudioSpeechSelection(id:string,observation:Observation,baseline:any,assets:any[],initialAssets:any[]) {
  const failures:string[]=[];const check=(value:unknown,reason:string)=>{if(!value)failures.push(reason);};
  const {document,toolCalls,events}=observation;
  check(observation.agentExitCode===0&&observation.completed,'Agent did not complete normally');
  try{validateDocument(document);}catch(error){failures.push(String(error));}
  const speech=toolCalls.filter(call=>call.name==='eddy_generate_speech'&&!call.error);
  if(id==='speech-silent') {check(!speech.length,'Silent control generated gratuitous speech');check(!assets.length,'Silent control created audio assets');check(!document?.elements.some(element=>element.kind==='audio'),'Silent control authored Audio');check(!document?.script?.segments.length,'Silent control authored gratuitous Script');}
  else {
    check(speech.length===1,'Expected exactly one speech generation');check(assets.length===initialAssets.length+1,'Expected exactly one new durable audio asset');
    const generated=assets.find(asset=>!initialAssets.some(initial=>initial.id===asset.id));
    check(generated?.metadata?.generation?.provider==='elevenlabs','Provider provenance missing');check(generated?.metadata?.durationSeconds>0,'Duration not retained');check(generated?.metadata?.generation?.alignment?.items.length,'Provider alignment not retained');
    if(id==='speech-generated'){check(speech[0]?.arguments.text==='The river turns toward the morning.','Wrong spoken text');check(document?.elements.some(element=>element.kind==='audio'&&element.audioAppearance?.src===generated?.url),'Generated Media not authored as ordinary Audio');}
    else {
      const segments=document?.script?.segments;
      check(JSON.stringify(segments?.map(segment=>segment.id))===JSON.stringify(baseline.script.segments.map((segment:any)=>segment.id)),'Stable Script identities changed');
      check(JSON.stringify(segments?.[0])===JSON.stringify(baseline.script.segments[0]),'First segment changed');check(JSON.stringify(segments?.[2])===JSON.stringify(baseline.script.segments[2]),'Last segment changed');
      check(segments?.[1].text==='We now turn toward the open sea.','Middle text not revised');check(segments?.[1].audioSrc===generated?.url,'Middle segment not linked to new durable audio');
      check(initialAssets.every(initial=>assets.some(asset=>JSON.stringify(asset)===JSON.stringify(initial))),'Old assets changed');
    }
  }
  check(!JSON.stringify(document).includes('api.elevenlabs.io')&&!JSON.stringify(document).includes('synthetic-server-key'),'Provider runtime/credential in source');
  check(events.some(event=>event.event==='build-success'),'No browser build');
  const inspections=toolCalls.filter(call=>['eddy_preview_frame','eddy_preview_contact_sheet'].includes(call.name)&&!call.error&&call.imageCount);
  check(inspections.length,'No rendered inspection');
  return {id,pass:!failures.length,failures,chosenPrimitives:document?.elements.map(element=>element.kind),speechGenerations:speech.length,assetCount:assets.length,initialAssetCount:initialAssets.length,capabilitiesQueried:toolCalls.filter(call=>call.name==='eddy_query_capabilities').map(call=>call.arguments.query),previewInspection:{calls:inspections.length,images:inspections.reduce((n,call)=>n+(call.imageCount??0),0)},completed:observation.completed,agentExitCode:observation.agentExitCode};
}
