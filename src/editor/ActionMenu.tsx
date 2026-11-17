import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

type Action = { label: string; onSelect?: () => void; disabled?: boolean; divider?: boolean; selected?: boolean };

export function ActionMenu({ label, items, disabled = false, accessibleLabel = label, selection = false, required, invalid }: { label: string; items: Action[]; disabled?: boolean; accessibleLabel?: string; selection?: boolean; required?: boolean; invalid?: boolean }) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = () => { setOpen(false); trigger.current?.focus(); };
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  useLayoutEffect(() => {
    if (!open || !trigger.current || !menu.current) return;
    const anchor = trigger.current.getBoundingClientRect();
    const bounds = menu.current.getBoundingClientRect();
    setPosition({ left: Math.max(8, Math.min(anchor.left, window.innerWidth - bounds.width - 8)), top: Math.max(8, Math.min(anchor.bottom + 6, window.innerHeight - bounds.height - 8)) });
    (menu.current.querySelector<HTMLButtonElement>('[aria-selected="true"]:not(:disabled)') ?? menu.current.querySelector<HTMLButtonElement>('button:not(:disabled)'))?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setOpen(false);
    };
    const resize = () => setOpen(false);
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', resize);
    return () => { document.removeEventListener('pointerdown', outside); window.removeEventListener('resize', resize); };
  }, [open]);
  return <>
    <button ref={trigger} type="button" className="action-menu-trigger" role={selection ? 'combobox' : undefined} aria-label={accessibleLabel} aria-required={selection ? required : undefined} aria-invalid={selection ? invalid : undefined} disabled={disabled} aria-haspopup={selection ? 'listbox' : 'menu'} aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => setOpen(!open)} onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true); }
      }}>{label}<svg className="action-menu-caret" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="m3 4.5 3 3 3-3" /></svg></button>
    {open && createPortal(<div id={id} ref={menu} role={selection ? 'listbox' : 'menu'} aria-label={accessibleLabel} className="action-menu" style={position} onKeyDown={(event) => {
      const buttons = [...(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      if (event.key === 'Tab') close();
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }
    }}>{items.map((item, index) => <button key={`${index}:${item.label}`} type="button" role={selection ? 'option' : 'menuitem'} aria-selected={selection ? Boolean(item.selected) : undefined} className={item.divider ? 'has-divider' : undefined} disabled={item.disabled} onClick={() => { close(); item.onSelect?.(); }}>{item.label}</button>)}</div>, document.body)}
  </>;
}
