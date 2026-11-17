import { useLayoutEffect, useRef, useState, type PointerEventHandler, type ReactNode } from 'react';

export const PreviewFit = ({ width, height, children, zoom, onPointerDownCapture }: { width: number; height: number; children: ReactNode; zoom?: number; onPointerDownCapture?: PointerEventHandler<HTMLDivElement> }) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [available, setAvailable] = useState({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const measure = () => setAvailable((current) => {
      const next = { width: host.clientWidth, height: host.clientHeight };
      return current.width === next.width && current.height === next.height ? current : next;
    });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  const ratio = width / height;
  const fittedWidth = zoom ? width * zoom : available.width && available.height ? Math.min(available.width, available.height * ratio) : 0;
  const fittedHeight = fittedWidth ? fittedWidth / ratio : 0;

  return <div ref={hostRef} className={`preview-fit ${zoom ? 'is-zoomed' : ''}`} onPointerDownCapture={onPointerDownCapture}><div className="preview-aspect" style={{ aspectRatio: `${width} / ${height}`, width: fittedWidth || '100%', height: fittedHeight || 'auto', ...(zoom ? {maxWidth:'none',maxHeight:'none'} : {}) }}>{children}</div></div>;
};
