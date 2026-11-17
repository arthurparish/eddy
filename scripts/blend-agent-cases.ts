import type { Observation } from './capability-selection-cases';
import { resolveElementPosition, resolveProperty, stackedChildElements } from '../src/editor/document';
import { validateDocument } from '../src/shared/documentValidation';
import { assertWebRenderSupported } from '../src/shared/webRenderSupport';

// These briefs and evaluators are never part of the product's composing-agent context.
export const blendAgentCases = [
  { id: 'interacting-overlap', request: 'Create a composition of overlapping editable visual elements. Their overlap should visibly interact with the colours beneath, rather than simply occlude them. Keep the visual elements independently editable.' },
  { id: 'ordinary-layering', request: 'Create a clean composition with a solid blue background rectangle and a smaller solid orange foreground rectangle placed over it. Keep both rectangles separately editable, with crisp opaque colours.' },
] as const;

export function scoreBlendSelection(id: string, observation: Observation) {
  const { document, toolCalls, events } = observation, failures: string[] = [];
  const check = (condition: unknown, message: string) => { if (!condition) failures.push(message); };
  check(observation.completed && observation.agentExitCode === 0, 'Real composing agent must complete its session successfully');
  try { validateDocument(document); assertWebRenderSupported(document); } catch (error) { failures.push(String(error)); }
  const elements = document?.elements ?? [], visuals = elements.filter(e => e.kind !== 'group');
  check(visuals.length >= 2, 'Multiple independently editable visual elements retained');
  check(!visuals.some(e => ['video', 'image'].includes(e.kind) || e.shapeAppearance?.fill.includes('url(')), 'Requested native visuals must not be flattened to media');
  const blending = elements.filter(e => e.blendMode && e.blendMode !== 'normal');
  if (id === 'interacting-overlap') {
    const frames = toolCalls.filter(c => !c.error && ['eddy_preview_frame', 'eddy_preview_contact_sheet'].includes(c.name)).flatMap(c => c.arguments.frames ?? [c.arguments.frame]);
    // Judge observable overlap semantics; normal alpha can also satisfy this brief.
    const interacting = elements.filter(e => blending.includes(e) || frames.some(frame => resolveProperty(e, 'opacity', frame) > 0 && resolveProperty(e, 'opacity', frame) < 1));
    check(interacting.length, 'Requested interacting overlap must mix with underlying editable content');
    const bounds = (e: typeof elements[number], frame: number) => {
      const p = resolveElementPosition(document!, e, frame);
      return { x: p.x, y: p.y, w: resolveProperty(e, 'width', frame), h: resolveProperty(e, 'height', frame) };
    };
    check(interacting.some(front => elements.some(back => back.id !== front.id && back.parentId === front.parentId && back.kind !== 'group' && stackedChildElements(document!, front.parentId).indexOf(back) < stackedChildElements(document!, front.parentId).indexOf(front) && frames.some(frame => {
      if (!Number.isFinite(frame) || frame < front.inFrame || frame >= front.outFrame || frame < back.inFrame || frame >= back.outFrame) return false;
      const a = bounds(front, frame), b = bounds(back, frame);
      return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    }))), 'Authored interaction must have an active overlapping editable backdrop');
  } else {
    check(blending.length === 0 && elements.every(e => e.blendMode === undefined), 'Opaque stacking retains omitted default normal; no gratuitous blendMode');
    check(visuals.filter(e => e.kind === 'shape').length >= 2, 'Simple rectangles remain Shapes');
    check(visuals.every(e => e.base.opacity === 1 && e.base.reveal === 1 && !e.mask && !e.effects?.length), 'Ordinary opaque layering stays opaque and unprocessed');
  }
  const inspected = toolCalls.filter(c => !c.error && c.imageCount && ['eddy_preview_frame', 'eddy_preview_contact_sheet'].includes(c.name));
  check(inspected.length, 'Composing model inspected a real rendered preview');
  check(events.some(e => e.event === 'build-success'), 'Source passed the real browser compiler');
  return { id, pass: failures.length === 0, failures, chosenPrimitives: visuals.map(e => e.kind), modes: blending.map(e => ({ id: e.id, mode: e.blendMode })), previewInspection: { calls: inspected.length, images: inspected.reduce((n, c) => n + (c.imageCount ?? 0), 0) }, completed: observation.completed, agentExitCode: observation.agentExitCode, resultingDocument: document };
}
