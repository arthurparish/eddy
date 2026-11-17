import type { Observation } from './capability-selection-cases';
import { mapMediaCue } from '../src/shared/mediaCues';

export const speechCases = [
  { id: 'spoken-feature-reveal', asset: 'video', fixture: 'spoken', request: 'Use the supplied instructional video. Bring in an editable annotation when the voiceover starts discussing the custom collection. Work out the spoken timing yourself and inspect the rendered result.' },
  { id: 'word-aligned-emphasis', asset: 'video', fixture: 'spoken', request: 'Use the supplied instructional video and visually emphasize the phrase custom collection when it is spoken. Keep the emphasis editable, derive the speech timing yourself, and inspect the result.' },
  { id: 'offset-spoken-source', asset: 'video', fixture: 'spoken', request: 'Use the supplied instructional video with a nonzero source trim and a start after composition frame zero. Bring in an editable annotation when the voiceover discusses the custom collection. Derive the speech timing, map it through that offset Video, and inspect the result.' },
] as const;
export function scoreSpeechSelection(id: string, observation: Observation) {
  const failures: string[] = [], check = (condition: unknown, reason: string) => { if (!condition) failures.push(reason); };
  const calls = observation.toolCalls as (Observation['toolCalls'][number] & { result?: any })[];
  const transcripts = calls.filter(c => c.name === 'eddy_transcribe_media' && !c.error && c.result?.words?.length).map(c => c.result);
  check(transcripts.length, 'No real transcript with words');
  check(observation.agentExitCode === 0 && observation.completed, 'Agent did not complete');
  const words = transcripts.flatMap(t => t.words), phrase = words.find((w: any, i: number) => /custom/i.test(w.text) && /collection/i.test(words[i + 1]?.text ?? ''));
  check(phrase, 'Relevant spoken phrase missing');
  const sentence = transcripts.flatMap(t => t.sentences).find((s: any) => /custom collection/i.test(s.text));
  const target = id === 'word-aligned-emphasis' ? phrase : sentence;
  const doc = observation.document, video = doc?.elements.find(e => e.kind === 'video' && e.videoAppearance?.src === observation.assetUrl);
  check(video, 'Supplied Video missing');
  const mappings = calls.filter(c => c.name === 'eddy_map_media_cues' && !c.error).flatMap(c => c.result?.mappings ?? []);
  check(target && mappings.some((m: any) => Math.abs(m.sourceTimeSeconds - target.startSeconds) < .3 && m.active), 'Spoken phrase was not mapped through the shared tool');
  const expected = doc && video && target ? mapMediaCue(doc, video.id, target.startSeconds) : null;
  const accompanying = doc?.elements.filter(e => e.kind !== 'video') ?? [];
  const authored = accompanying.flatMap(e => [e.inFrame, ...e.tracks.flatMap(t => t.segments.flatMap(s => [s.start, s.end]))]);
  check(expected?.active && authored.some(frame => Math.abs(frame - expected.compositionFrame) <= Math.ceil(doc!.fps * .3)), 'Editable lifecycle/track does not align with the spoken phrase within 0.3 seconds');
  if (id === 'word-aligned-emphasis') check(accompanying.some(e => e.tracks.some(t => t.segments.some(s => s.from !== s.to)) || e.inFrame > 0 && e.outFrame < doc!.duration && e.outFrame > e.inFrame), 'No editable emphasis lifecycle or animation');
  if (id === 'offset-spoken-source') check(video && video.inFrame > 0 && video.videoAppearance!.sourceStartFrame > 0, 'Nonzero source trim and composition start missing');
  check(!/"(?:transcriptSync|speechSync|mediaSync)"\s*:/.test(JSON.stringify(doc)), 'Hidden speech sync data');
  const inspections = calls.filter(c => ['eddy_preview_frame', 'eddy_preview_contact_sheet'].includes(c.name) && !c.error && c.imageCount);
  check(inspections.length, 'No model-visible rendered inspection');
  return { id, pass: failures.length === 0, failures, completed: observation.completed, agentExitCode: observation.agentExitCode,
    phrase, target, mapping: expected, chosenPrimitives: accompanying.map(e => e.kind), previewInspection: { calls: inspections.length, images: inspections.reduce((n, c) => n + (c.imageCount ?? 0), 0) },
    capabilitiesQueried: calls.filter(c => c.name === 'eddy_query_capabilities').map(c => c.arguments.query), buildCount: observation.events.filter(e => e.event === 'build-success').length };
}
