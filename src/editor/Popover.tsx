import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

// A title-bar button that opens a panel under it. Clicks inside the panel, or inside a menu or list it opened
// (MenuSelect and ActionMenu render theirs in a portal), keep it open; Escape or a click elsewhere closes it.
export function Popover({ label, accessibleLabel, title, className = '', panelClassName = '', disabled = false, children }: { label: ReactNode; accessibleLabel: string; title?: string; className?: string; panelClassName?: string; disabled?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), id = useId();
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (root.current?.contains(target) || target?.closest?.('[role="menu"],[role="listbox"],[role="dialog"]')) return;
      setOpen(false);
    };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('[role="menu"],[role="listbox"]')) { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', key); };
  }, [open]);
  return <div ref={root} className={`editor-popover ${className}`}>
    <button ref={trigger} type="button" aria-label={accessibleLabel} title={title ?? accessibleLabel} aria-expanded={open} aria-controls={id} disabled={disabled} className={open ? 'is-active' : ''} onClick={() => setOpen(value => !value)}>{label}</button>
    <div id={id} className={`editor-popover-panel ${panelClassName}`} hidden={!open} role="group" aria-label={accessibleLabel}>{children}</div>
  </div>;
}
