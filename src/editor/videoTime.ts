import type { CompositionElement } from './document';

export const videoSourceFrame = (element: CompositionElement, frame: number) =>
  Math.max(0, frame - element.inFrame + (element.videoAppearance?.sourceStartFrame ?? 0));
export const videoSourceTime = (element: CompositionElement, frame: number, fps: number) => videoSourceFrame(element, frame) / fps;
