export function reviewPlan(document, windows) {
  const { duration, fps } = document;
  if (!Number.isInteger(duration) || duration < 1 || !Number.isFinite(fps) || fps <= 0) throw new Error('Review requires a valid frame count and frame rate.');
  if (![document.width, document.height].every(value => Number.isInteger(value) && value > 0 && value <= 4096)) throw new Error('Native review dimensions must be 1–4096 pixels.');
  const inside = frame => Number.isInteger(frame) && frame >= 0 && frame < duration;
  const markers = new Map();
  const mark = (frame, reason) => { if (inside(frame)) markers.set(frame, [...(markers.get(frame) ?? []), reason]); };
  mark(0, 'composition start'); mark(duration - 1, 'last frame');
  for (const element of document.elements) {
    if (!element.visible || element.kind === 'audio') continue;
    mark(element.inFrame, `${element.id}: enters`); mark(element.outFrame, `${element.id}: exits`);
    for (const track of element.tracks ?? []) for (const segment of track.segments) {
      mark(segment.start, `${element.id}.${track.property}: starts`); mark(segment.end, `${element.id}.${track.property}: ends`);
    }
    for (const cue of element.textCues ?? []) mark(cue.frame, `${element.id}: text changes`);
    if (element.textAnimation?.enabled) {
      mark(element.textAnimation.start, `${element.id}: text animation starts`);
      mark(element.textAnimation.start + element.textAnimation.duration, `${element.id}: first text unit settles`);
    }
  }
  const overview = new Set([0, duration - 1]);
  const overviewStep = Math.max(1, fps / 6, (duration - 1) / 239);
  for (let i = 0; i * overviewStep < duration; i++) overview.add(Math.round(i * overviewStep));
  const boundaryFrames = new Set();
  for (const frame of markers.keys()) for (const offset of [-1, 0, 1]) if (inside(frame + offset)) boundaryFrames.add(frame + offset);
  const dense = windows ?? (duration <= fps * 3 ? [{ from: 0, to: duration }] : [{ from: 0, to: Math.min(duration, Math.ceil(fps / 2)) }, { from: Math.max(0, duration - Math.ceil(fps / 2)), to: duration }]);
  if (!Array.isArray(dense) || dense.some(window => !Number.isInteger(window.from) || !Number.isInteger(window.to) || window.from < 0 || window.to > duration || window.from >= window.to)) throw new Error('Windows use integer [from,to) frames inside the composition.');
  if (dense.reduce((sum, window) => sum + window.to - window.from, 0) > 1800) throw new Error('Dense windows exceed 1,800 frames. Use narrower windows.');
  const sequences = [{ name: 'overview', frames: [...overview].filter(inside).sort((a, b) => a - b), cadence: `up to 6 samples/second; maximum gap ${Math.ceil(overviewStep)} frames (${(Math.ceil(overviewStep) / fps).toFixed(3)}s)` },
    { name: 'boundaries', frames: [...boundaryFrames].sort((a, b) => a - b), cadence: 'source marker and adjacent frames; source markers are not exhaustive visual beat detection' },
    ...dense.map(({ from, to }) => ({ name: `window-${from}-${to}`, from, to, frames: Array.from({ length: to - from }, (_, i) => from + i), cadence: `every frame at ${fps} fps` }))];
  const frames = [...new Set(sequences.flatMap(sequence => sequence.frames))].sort((a, b) => a - b);
  if (frames.length > 1800) throw new Error('Review exceeds 1,800 captures per result. Use narrower explicit windows.');
  return { duration, fps, seconds: duration / fps, markers: [...markers].map(([frame, reasons]) => ({ frame, reasons })).sort((a, b) => a.frame - b.frame), sequences, frames,
    coverage: { capturedFrames: frames.length, totalFrames: duration, complete: frames.length === duration, unsampledFrames: duration - frames.length },
    limits: ['Stills show sampled poses and timing, not perceived playback smoothness or sound.', 'Source markers guide inspection; judge only rendered evidence.'] };
}
