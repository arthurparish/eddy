import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export type EditorShellProps = {
  readOnly: boolean;
  workspaceClassName: string;
  onExit: () => void;
  // Title bar: the project name and save state after the brand, then the editor's actions on the right.
  title: ReactNode;
  actions: ReactNode;
  before?: ReactNode;
  after?: ReactNode;
  children: ReactNode;
};

// Widths at which the editor changes layout (editorShell.css): the full-window grid from 860 px, the sidebar layout
// below it, and a compact transport at 560 px or less.
const layoutFor = (width: number) => width >= 860 ? 'is-wide' : width > 560 ? 'is-narrow' : 'is-narrow is-compact';

// The editor's frame: a title bar over a workspace that lays itself out by the editor's own width. The width is
// measured here rather than with a CSS container query, whose containment made every playback frame re-lay out the
// whole editor.
export const EditorShell = ({ readOnly, workspaceClassName, onExit, title, actions, before, after, children }: EditorShellProps) => {
  const shell = useRef<HTMLElement>(null);
  const [layout, setLayout] = useState(() => layoutFor(typeof window === 'undefined' ? 1440 : window.innerWidth));
  useLayoutEffect(() => {
    const element = shell.current; if (!element) return;
    const measure = () => setLayout(layoutFor(element.getBoundingClientRect().width));
    measure(); const observer = new ResizeObserver(measure); observer.observe(element); return () => observer.disconnect();
  }, []);
  // At full width the title bar heads the right-hand column instead of spanning the window, so the canvas runs the full
  // height. The Takes view keeps it across the top. `editor-status-slot` is where a host (the artifact) shows its save
  // state.
  const side = layout === 'is-wide' && !/\bis-takes\b/.test(workspaceClassName);
  const titlebar = <header className={`editor-titlebar ${side ? 'is-side' : ''}`}>
    <button type="button" className="editor-brand" aria-label="Back to Projects" title="Back to Projects" onClick={onExit}>Eddy<span>.</span></button>
    <div className="editor-title">{title}<span className="editor-status-slot" /></div>
    <div className="editor-actions">{actions}</div>
  </header>;
  return <main ref={shell} className={`studio-shell sites-editor editor-shell ${layout} ${readOnly ? 'is-read-only' : ''}`}>
    {before}
    {!side && titlebar}
    <div className={workspaceClassName}>
      {side && titlebar}
      {children}
    </div>
    {after}
  </main>;
};
