import { useEffect, useId, useRef, type ReactNode } from 'react';

// A modal dialog over the editor for content that used to live in a sidebar pane (Versions, Media library, Audio &
// speech). Its content stays mounted while closed, as the panes' did, so uploads and drafts survive closing it.
export function EditorDialog({ open, title, onClose, className = '', children }: { open: boolean; title: string; onClose: () => void; className?: string; children: ReactNode }) {
  const id = useId(), box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>('button, input, textarea, select, [tabindex]:not([tabindex="-1"])')?.focus();
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('[role="menu"],[role="listbox"]')) { event.stopPropagation(); onClose(); } };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); previous?.focus?.(); };
  }, [open]);
  return <div className="editor-dialog-backdrop" hidden={!open} onPointerDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div ref={box} className={`editor-dialog ${className}`} role={open ? 'dialog' : undefined} aria-modal={open ? true : undefined} aria-labelledby={id}>
      <header><h2 id={id}>{title}</h2><button type="button" className="editor-dialog-close" aria-label={`Close ${title}`} onClick={onClose}>✕</button></header>
      <div className="editor-dialog-body">{children}</div>
    </div>
  </div>;
}
