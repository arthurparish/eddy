import { useLayoutEffect, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useDelayRender } from 'remotion';
import { resolveProperty, textAtFrame, type CompositionElement } from './document';
import { measureTextElement } from './textLayout';

/** Legacy text bypasses this component entirely. Alignment changes content, never the box or transform pivot. */
export function AlignedText({ element, frame, children }: { element: CompositionElement; frame: number; children: ReactNode }) {
  const key = JSON.stringify([textAtFrame(element, frame), ...(['width','height','fontSize','letterSpacing'] as const).map(p => resolveProperty(element, p, frame)), element.textAppearance, !!element.textAnimation?.enabled && element.textAnimation.mode !== 'counter']);
  const [layout, setLayout] = useState<{ key: string; x: number; y: number }>();
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  useLayoutEffect(() => {
    const controller = new AbortController(), handle = delayRender('Align typography');
    void measureTextElement(element, frame, controller.signal).then(measured => {
      if (!controller.signal.aborted) flushSync(() => setLayout({ key, ...measured.alignmentOffset }));
    }).catch(error => { if (!controller.signal.aborted) cancelRender(error); }).finally(() => continueRender(handle));
    return () => { controller.abort(); continueRender(handle); };
  }, [key, delayRender, continueRender, cancelRender]);
  const current = layout?.key === key ? layout : undefined;
  return <span data-text-alignment-ready={!!current} style={{ display: 'flex', width: '100%', height: '100%', alignItems: 'center', justifyContent: 'inherit',
    opacity: current ? 1 : 0, transform: current ? `translate(${current.x}px, ${current.y}px)` : undefined }}>{children}</span>;
}
