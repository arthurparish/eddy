import type { ReactNode } from 'react';
import './editorShell.css';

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

// The editor's frame: a title bar over a workspace that lays itself out by its own width (editorShell.css).
export const EditorShell = ({ readOnly, workspaceClassName, onExit, title, actions, before, after, children }: EditorShellProps) => (
  <main className={`studio-shell sites-editor editor-shell ${readOnly ? 'is-read-only' : ''}`}>
    {before}
    <header className="editor-titlebar">
      <button type="button" className="editor-brand" aria-label="Back to Projects" title="Back to Projects" onClick={onExit}>Eddy<span>.</span></button>
      <div className="editor-title">{title}</div>
      <div className="editor-actions">{actions}</div>
    </header>
    <div className={workspaceClassName}>
      {children}
    </div>
    {after}
  </main>
);
