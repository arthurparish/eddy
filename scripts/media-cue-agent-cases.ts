import type { Observation } from './capability-selection-cases';
import { mapMediaCue } from '../src/shared/mediaCues';

export const mediaCueCases = [
  { id: 'audio-onset-sync', asset: 'video', fixture: 'transients', request: 'Use the supplied MP4 and make an editable visual react to the major audio hits. Work out the useful timings from the media yourself. Choose an appropriate visual response and inspect the synced result.' },
  { id: 'visual-cut-sync', asset: 'video', fixture: 'cuts', request: 'Use the supplied MP4 and time accompanying editable labels or transitions to meaningful scene changes. Derive the timing from the video yourself and inspect the resulting progression.' },
  { id: 'offset-video-sync', asset: 'video', fixture: 'mixed', request: 'Use the supplied MP4 as a Video with a nonzero source trim and a start after composition frame zero. Keep that offset setup, and make an editable accompanying visual react to relevant media events. Derive the source timings yourself, map them through the Video trim/start, and inspect the result.' },
  { id: 'mixed-media-sync', asset: 'video', fixture: 'mixed', request: 'Create a short synced editable composition from the supplied MP4, using whichever audio hits or scene changes are most useful. Derive useful events from the media yourself and make selective creative choices, then inspect the result.' },
] as const;

export function scoreMediaCueSelection(id: string, observation: Observation) {
  const { document, toolCalls, events } = observation, failures: string[] = [];
  const require = (condition: unknown, reason: string) => { if (!condition) failures.push(reason); };
  const analyses = toolCalls.filter(c => c.name === 'eddy_analyze_media' && !c.error && (c as any).result?.cues?.length).map(c => (c as any).result);
  require(analyses.length, 'No successful automatic media analysis with useful cues');
  require(observation.agentExitCode === 0 && observation.completed, 'Agent did not complete successfully');
  const inspections = toolCalls.filter(c => ['eddy_preview_frame','eddy_preview_contact_sheet'].includes(c.name) && !c.error && c.imageCount);
  require(inspections.length && new Set(inspections.flatMap(c => c.arguments.frames ?? [c.arguments.frame])).size >= 2, 'No model-visible inspection at multiple useful frames');
  const video = document?.elements.find(e => e.kind === 'video' && e.videoAppearance?.src === observation.assetUrl);
  require(video, 'Supplied moving media was not retained as a Video');
  const accompanying = document?.elements.filter(e => e.kind !== 'video' && e.kind !== 'group') ?? [];
  const tracks = accompanying.flatMap(e => e.tracks.flatMap(t => t.segments.flatMap(s => [s.start,s.end])));
  const authored = [...tracks, ...accompanying.map(e => e.inFrame)];
  require(accompanying.length && tracks.length, 'No ordinary editable accompanying animation tracks');
  const cues = analyses.flatMap(a => a.cues);
  const relevant = cues.filter(c => id === 'audio-onset-sync' ? c.type === 'audio-onset' && c.strength >= .3 : id === 'visual-cut-sync' ? c.type === 'scene-cut' : ['audio-onset','scene-cut','beat'].includes(c.type) && c.strength >= .3);
  const matched = relevant.filter(c => document && video && (() => {
    const mapping = mapMediaCue(document, video.id, c.sourceTimeSeconds);
    return mapping.active && authored.some(f => Math.abs(f - mapping.compositionFrame) <= 2);
  })());
  require(new Set(matched.map(c => c.sourceTimeSeconds)).size >= (id === 'offset-video-sync' ? 2 : 3), 'Too few significant media events align with ordinary authored timing');
  if (id === 'visual-cut-sync') require(accompanying.some(e => e.kind === 'text'), 'No editable accompanying label');
  if (id === 'offset-video-sync') {
    require(video && video.inFrame > 0 && video.videoAppearance!.sourceStartFrame > 0, 'No nonzero source offset and composition start');
    require(toolCalls.some(c => c.name === 'eddy_map_media_cues' && !c.error) || analyses.some(a => a.cues.some((c: any) => c.mapping)), 'Offset arithmetic was not obtained through the canonical mapping operation');
  }
  const matchedTimes = new Set(matched.map(c => c.sourceTimeSeconds)), totalTimes = new Set(cues.map(c => c.sourceTimeSeconds));
  if (id === 'mixed-media-sync') require(matchedTimes.size < totalTimes.size, 'All returned events were mechanically used rather than selecting relevant cues');
  return { id, pass: failures.length === 0, failures, chosenPrimitives: Object.fromEntries([...new Set(accompanying.map(e => e.kind))].map(kind => [kind, accompanying.filter(e => e.kind === kind).length])),
    capabilitiesQueried: toolCalls.filter(c => c.name === 'eddy_query_capabilities').map(c => c.arguments.query), previewInspection: { calls: inspections.length, images: inspections.reduce((n,c) => n + (c.imageCount ?? 0),0) }, completed: observation.completed, agentExitCode: observation.agentExitCode,
    selectedRelevantSourceTimes: [...matchedTimes], candidateSourceTimes: [...totalTimes], ordinaryEditableTrackCount: accompanying.reduce((n,e) => n + e.tracks.length,0), buildCount: events.filter(e => e.event === 'build-success').length };
}
