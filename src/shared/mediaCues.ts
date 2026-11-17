import type { CompositionDocument, CompositionElement } from '../editor/document';

export const mediaAnalysisVersion = 'signal-cues-1';
export const cueTypes = ['audio-onset', 'amplitude-change', 'silence-start', 'silence-end', 'beat', 'scene-cut', 'frame-change', 'visual-change-region'] as const;
export type MediaCue = { type: typeof cueTypes[number]; timeSeconds: number; sourceTimeSeconds: number; frame: number | null; strength: number; confidence: number; metadata: Record<string, number | string> };
export type AnalysisParameters = { families: ('audio' | 'video')[]; startSeconds: number; endSeconds: number | null; sensitivity: 'strong' | 'medium' | 'all'; maxCandidates: number };
export const mediaAnalysisProperties = {
  assetId: { type: 'string' }, families: { type: 'array', items: { type: 'string', enum: ['audio', 'video'] }, minItems: 1, maxItems: 2 },
  startSeconds: { type: 'number', minimum: 0 }, endSeconds: { type: 'number', exclusiveMinimum: 0 },
  sensitivity: { type: 'string', enum: ['strong', 'medium', 'all'] }, maxCandidates: { type: 'integer', minimum: 1, maximum: 256 },
  elementId: { type: 'string' },
};
export const mediaAnalysisDescription = 'Analyse an existing project MP4 offline for candidate audio/visual timing cues without changing source/document. No user timestamps required. Defaults: both families, medium sensitivity, 64 candidates. Optional source-time range (at most 120 seconds), strong/medium/all and maxCandidates (1–256); truncation is reported. Requires a responsive browser executor. elementId maps source cues through a current built Video offset, active range and parent gates; build first. Confidence is advisory signal evidence, not semantic understanding. Author selected cues with ordinary editable tracks, then inspect a useful preview range.';
export function analysisParameters(input: Record<string, unknown>): AnalysisParameters {
  const families = input.families ?? ['audio', 'video'], startSeconds = input.startSeconds ?? 0, endSeconds = input.endSeconds ?? null;
  const sensitivity = input.sensitivity ?? 'medium', maxCandidates = input.maxCandidates ?? 64;
  if (!Array.isArray(families) || !families.length || families.length > 2 || families.some(f => f !== 'audio' && f !== 'video') || new Set(families).size !== families.length
    || typeof startSeconds !== 'number' || !Number.isFinite(startSeconds) || startSeconds < 0
    || endSeconds !== null && (typeof endSeconds !== 'number' || !Number.isFinite(endSeconds) || endSeconds <= startSeconds || endSeconds - startSeconds > 120)
    || !['strong', 'medium', 'all'].includes(String(sensitivity)) || !Number.isInteger(maxCandidates) || Number(maxCandidates) < 1 || Number(maxCandidates) > 256) throw new Error('Invalid media analysis parameters. Choose audio/video, a positive range up to 120 seconds, strong/medium/all and 1–256 candidates.');
  return { families: [...families].sort(), startSeconds, endSeconds, sensitivity, maxCandidates } as AnalysisParameters;
}

// Source timestamps stay unrounded; each frame is independently rounded at the composition rate.
export function mapMediaCue(document: CompositionDocument, elementId: string, sourceTimeSeconds: number) {
  const element = document.elements.find(e => e.id === elementId);
  const media = element?.kind === 'video' ? element.videoAppearance : element?.kind === 'audio' ? element.audioAppearance : undefined;
  if (!element || !media || !Number.isFinite(sourceTimeSeconds) || sourceTimeSeconds < 0 || !Number.isFinite(document.fps) || document.fps <= 0) throw new Error('Choose a Video or Audio and a nonnegative finite source timestamp in a valid composition.');
  const localFrame = sourceTimeSeconds * document.fps - media.sourceStartFrame;
  const compositionFrame = Math.round(sourceTimeSeconds * document.fps) - media.sourceStartFrame + element.inFrame;
  if (!Number.isSafeInteger(compositionFrame)) throw new Error('Source timestamp exceeds the safe composition frame range.');
  let inFrame = Math.max(0, element.inFrame), outFrame = Math.min(document.duration, element.outFrame), visible = element.visible;
  let parent: CompositionElement | undefined = element;
  const visited = new Set<string>([element.id]);
  while (parent.parentId) {
    parent = document.elements.find(e => e.id === parent!.parentId);
    if (!parent || visited.has(parent.id)) throw new Error('Invalid media parent hierarchy.');
    visited.add(parent.id); inFrame = Math.max(inFrame, parent.inFrame); outFrame = Math.min(outFrame, parent.outFrame); visible &&= parent.visible;
  }
  const exactFrame = localFrame + element.inFrame;
  return { sourceTimeSeconds, elementLocalTimeSeconds: localFrame / document.fps, compositionTimeSeconds: exactFrame / document.fps, compositionFrame, frameTimeSeconds: compositionFrame / document.fps,
    active: visible && exactFrame >= inFrame && exactFrame < outFrame && compositionFrame >= inFrame && compositionFrame < outFrame, activeRange: { inFrame, outFrame } };
}

const clamp = (value: number) => Math.max(0, Math.min(1, value));
export const makeCue = (type: MediaCue['type'], time: number, strength: number, confidence: number, metadata: MediaCue['metadata'] = {}): MediaCue => ({ type, timeSeconds: time, sourceTimeSeconds: time, frame: null, strength: clamp(strength), confidence: clamp(confidence), metadata });
function spaced(cues: MediaCue[], seconds: number) {
  const result: MediaCue[] = [];
  for (const cue of [...cues].sort((a, b) => b.strength - a.strength || a.timeSeconds - b.timeSeconds)) if (result.every(other => Math.abs(other.timeSeconds - cue.timeSeconds) >= seconds)) result.push(cue);
  return result.sort((a, b) => a.timeSeconds - b.timeSeconds);
}
export function audioCues(rms: number[], start: number, step = .01): MediaCue[] {
  const peak = Math.max(0, ...rms), cues: MediaCue[] = [], onsets: MediaCue[] = [];
  if (peak < .0001) return [];
  const silence = Math.max(.001, peak * .015);
  let silent = rms[0] <= silence, boundary = 0;
  for (let i = 1; i < rms.length; i++) {
    const level = rms[i], previous = rms[i - 1], jump = level - previous, time = start + i * step;
    const edge = i < 3;
    if (jump > Math.max(.0001, peak * .015) && jump >= (rms[i + 1] ?? 0) - level && level > silence) onsets.push(makeCue('audio-onset', time, jump / peak, edge ? .25 : clamp(jump / Math.max(level, .0001)), { rms: level, resolutionSeconds: step, ...(edge ? { boundary: 'analysis-start; decoder priming or clipped context may resemble an onset' } : {}) }));
    const change = Math.abs(jump) / peak;
    if (change > .03) cues.push(makeCue('amplitude-change', time, change, edge ? .25 : change, { direction: jump > 0 ? 'rise' : 'fall', rms: level, resolutionSeconds: step, ...(edge ? { boundary: 'analysis-start' } : {}) }));
    const nextSilent = level <= silence;
    if (nextSilent !== silent) {
      if (nextSilent) boundary = i;
      else if (i - boundary >= Math.ceil(.12 / step)) {
        if (boundary > 0) cues.push(makeCue('silence-start', start + boundary * step, 1, .9, { endSeconds: time, thresholdRms: silence }));
        cues.push(makeCue('silence-end', time, 1, .9, { startSeconds: start + boundary * step, thresholdRms: silence }));
      }
      silent = nextSilent;
    }
  }
  if (silent && boundary > 0 && rms.length - boundary >= Math.ceil(.12 / step)) cues.push(makeCue('silence-start', start + boundary * step, 1, .9, { endSeconds: start + rms.length * step, thresholdRms: silence }));
  const hits = spaced(onsets, .08);
  cues.push(...hits);
  const major = hits.filter(c => c.strength >= .3 && c.confidence >= .5), intervals = major.slice(1).map((c, i) => c.timeSeconds - major[i].timeSeconds);
  if (intervals.length >= 3) {
    const sorted = [...intervals].sort((a, b) => a - b), interval = sorted[Math.floor(sorted.length / 2)];
    const agreement = intervals.filter(v => Math.abs(v - interval) <= interval * .08).length / intervals.length;
    if (interval >= .25 && interval <= 2 && agreement >= .85) cues.push(...major.map(c => makeCue('beat', c.timeSeconds, c.strength, agreement, { intervalSeconds: interval, bpm: 60 / interval, evidence: 'regular detected transients; advisory beat candidates' })));
  }
  return [...cues.filter(c => c.type !== 'amplitude-change'), ...spaced(cues.filter(c => c.type === 'amplitude-change'), .12)];
}
export function frameDifference(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  let difference = 0;
  for (let i = 0; i < a.length; i += 4) difference += (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3;
  return difference / (a.length / 4 * 255);
}
export function visualCues(changes: { time: number; difference: number; step: number }[]): MediaCue[] {
  const cues: MediaCue[] = [];
  let region: typeof changes[number] | undefined;
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    if (c.difference > .002 && c.difference >= (changes[i - 1]?.difference ?? 0) && c.difference > (changes[i + 1]?.difference ?? 0)) cues.push(makeCue(c.difference >= .28 ? 'scene-cut' : 'frame-change', c.time, c.difference, c.difference >= .28 ? Math.min(.95, .5 + c.difference / 2) : .6, { meanPixelDifference: c.difference, resolutionSeconds: c.step }));
    if (c.difference >= .01) region ??= c;
    else if (region) {
      if (c.time - region.time >= .25) cues.push(makeCue('visual-change-region', region.time, changes.filter(v => v.time >= region!.time && v.time < c.time).reduce((sum, v) => sum + v.difference, 0), .65, { endSeconds: c.time, resolutionSeconds: region.step, strengthMetric: 'cumulative sampled pixel change' }));
      region = undefined;
    }
  }
  if (region && changes.at(-1)!.time - region.time >= .25) cues.push(makeCue('visual-change-region', region.time, changes.filter(v => v.time >= region!.time).reduce((sum, v) => sum + v.difference, 0), .65, { endSeconds: changes.at(-1)!.time, resolutionSeconds: region.step, strengthMetric: 'cumulative sampled pixel change' }));
  return [...cues.filter(c => c.type === 'visual-change-region'), ...spaced(cues.filter(c => c.type !== 'visual-change-region'), .12)];
}
export function selectCues(cues: MediaCue[], parameters: AnalysisParameters) {
  const threshold = { strong: .3, medium: .08, all: 0 }[parameters.sensitivity];
  const eligible = cues.filter(c => c.strength >= threshold && c.timeSeconds >= parameters.startSeconds && (parameters.endSeconds === null || c.timeSeconds < parameters.endSeconds));
  const ranked = [...eligible].sort((a, b) => b.strength - a.strength || b.confidence - a.confidence || a.timeSeconds - b.timeSeconds || a.type.localeCompare(b.type));
  // Strengths from different signal families are not comparable; preserve each type under a dense limit.
  const groups = cueTypes.map(type => ranked.filter(c => c.type === type)).filter(group => group.length).sort((a, b) => b[0].strength - a[0].strength || b[0].confidence - a[0].confidence || a[0].timeSeconds - b[0].timeSeconds || a[0].type.localeCompare(b[0].type)), selected: MediaCue[] = [];
  for (let rank = 0; selected.length < parameters.maxCandidates && groups.some(group => group.length > rank); rank++) {
    for (const group of groups) if (group[rank] && selected.length < parameters.maxCandidates) selected.push(group[rank]);
  }
  selected.sort((a, b) => a.timeSeconds - b.timeSeconds || a.type.localeCompare(b.type));
  return { cues: selected, counts: { detected: cues.length, eligible: eligible.length, returned: selected.length, omittedByLimit: eligible.length - selected.length, belowSensitivity: cues.length - eligible.length } };
}
