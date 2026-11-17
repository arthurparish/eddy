import type { CompositionDocument } from '../src/editor/document';
import { activeRangeForElement, canEffectElement, effectForProperty, isEffectProperty, resolveProperty } from '../src/editor/document';
import { validateDocument } from '../src/shared/documentValidation';
import { assertWebRenderSupported } from '../src/shared/webRenderSupport';
import { mapMediaCue } from '../src/shared/mediaCues';
import type { Observation } from './capability-selection-cases';

export const mediaEffectsCases = [{
  id: 'media-effect-sync', asset: 'video', fixture: 'mixed',
  request: 'Use the supplied media and create an editable visual treatment that responds to a few of its most important moments. Use an effect where useful. Derive the timings from the media yourself and inspect the result.',
}] as const;

export function scoreMediaEffectSelection(observation: Observation, builds: CompositionDocument[] = []) {
  const { document, toolCalls, events } = observation, failures: string[] = [];
  const check = (condition: unknown, reason: string) => { if (!condition) failures.push(reason); };
  check(!/\d/.test(mediaEffectsCases[0].request), 'Qualification request supplied timestamps');
  check(observation.agentExitCode === 0 && observation.completed, 'Agent did not complete normally');
  try { validateDocument(document); assertWebRenderSupported(document); } catch (error) { failures.push(String(error)); }
  const calls = toolCalls as (Observation['toolCalls'][number] & { result?: any })[];
  const discovered = calls.filter(c => c.name === 'eddy_query_capabilities' && !c.error).flatMap(c => c.result ?? []).map(c => c.id);
  check(discovered.includes('effects'), 'Missing factual Effects capability discovery');
  const analyses = calls.filter(c => c.name === 'eddy_analyze_media' && !c.error && c.result?.cues?.length).map(c => c.result);
  check(analyses.length, 'No successful media analysis');
  const capabilitiesDiscovered = [...new Set([...discovered, ...(analyses.length ? ['media-timing-analysis'] : [])])];
  const cues = analyses.flatMap(a => a.cues);
  const video = document?.elements.find(e => e.kind === 'video' && e.videoAppearance?.src === observation.assetUrl);
  check(video, 'Supplied media was not retained as an ordinary Video');
  const mappings = calls.filter(c => c.name === 'eddy_map_media_cues' && !c.error).flatMap(c => c.result?.mappings ?? []);
  mappings.push(...cues.flatMap(c => c.mapping ? [c.mapping] : []));
  const animatedEffects = document?.elements.filter(e => canEffectElement(e.kind)).flatMap(element => element.tracks
    .filter(track => isEffectProperty(track.property) && effectForProperty(element, track.property)?.enabled && track.segments.some(s => s.from !== s.to))
    .map(track => ({ element, track, effect: effectForProperty(element, track.property)! }))) ?? [];
  check(animatedEffects.length, 'No enabled typed effect animated through normal parameter tracks');
  const chosen = cues.filter(c => ['audio-onset', 'beat', 'scene-cut', 'frame-change', 'visual-change-region'].includes(c.type) && c.strength >= .3)
    .flatMap(cue => {
      if (!document || !video) return [];
      const mapping = mapMediaCue(document, video.id, cue.sourceTimeSeconds);
      if (!mapping.active) return [];
      return animatedEffects.filter(({ element, track }) => {
        const range = activeRangeForElement(document, element);
        return mapping.compositionFrame >= range.start && mapping.compositionFrame < range.end && track.segments.some(s =>
          s.from !== s.to && [s.start, s.end].some(frame => Math.abs(frame - mapping.compositionFrame) <= 2));
      }).map(({ element, track, effect }) => ({ cue, mapping, elementId: element.id, effectId: effect.id, effectType: effect.type,
        parameter: track.property.split(':')[2], property: track.property, value: resolveProperty(element, track.property, mapping.compositionFrame) }));
    });
  check(chosen.length, 'No effect change aligns with an active detected cue');
  check(chosen.some(item => mappings.some(mapping => mapping.sourceTimeSeconds === item.mapping.sourceTimeSeconds
    && mapping.compositionFrame === item.mapping.compositionFrame && mapping.active)), 'Selected cue was not mapped through the canonical operation');
  const selectedTimes = [...new Set(chosen.map(item => item.cue.sourceTimeSeconds))], candidateTimes = [...new Set(cues.map(c => c.sourceTimeSeconds))];
  check(selectedTimes.length < candidateTimes.length, 'Every detected candidate was mechanically consumed');
  for (const { element, effect } of animatedEffects) {
    const first = builds.findIndex(build => build.elements.some(e => e.id === element.id && e.effects?.some(fx => fx.id === effect.id)));
    check(first >= 0 && builds.slice(first).every(build => build.elements.some(e => e.id === element.id && e.effects?.some(fx => fx.id === effect.id && fx.type === effect.type))), 'Animated effect ID did not remain stable across retained builds');
  }
  check(!/"(?:sync|mediaSync|cues|analysis|filter)"\s*:/.test(JSON.stringify(document)), 'Hidden sync/analysis data or arbitrary filter persisted in the document');
  const inspections = calls.filter(c => ['eddy_preview_frame', 'eddy_preview_contact_sheet'].includes(c.name) && !c.error && c.imageCount);
  check(new Set(inspections.flatMap(c => c.arguments.frames ?? [c.arguments.frame])).size >= 2, 'No model-visible rendered range inspection');
  check(events.some(e => e.event === 'build-success'), 'No successful browser build');
  return { id: 'media-effect-sync', pass: failures.length === 0, failures, chosenCues: chosen, selectedRelevantSourceTimes: selectedTimes,
    candidateSourceTimes: candidateTimes, capabilitiesQueried: discovered, capabilitiesDiscovered,
    discoveryEvidence: { effects: 'Returned factual capability metadata', mediaTimingAnalysis: 'Advertised MCP operation successfully used with actual cue evidence' }, chosenPrimitives: document?.elements.map(e => e.kind),
    previewInspection: { calls: inspections.length, images: inspections.reduce((n, c) => n + (c.imageCount ?? 0), 0) },
    buildCount: events.filter(e => e.event === 'build-success').length, stableEffectIds: animatedEffects.map(item => item.effect.id),
    completed: observation.completed, agentExitCode: observation.agentExitCode, editable: failures.length === 0 };
}
