import type * as React from 'react';
import type { ReactNode } from 'react';
import type { EditorServerProps, SaveState } from './editorTypes';

export type EditorShellProps = {
  server: EditorServerProps;
  projectOpen: boolean;
  setProjectOpen: React.Dispatch<React.SetStateAction<boolean>>;
  sidebarIcon: (right?: boolean) => React.JSX.Element;
  projectPane: "project" | "media" | "script" | "agent" | "history";
  openProjectPane: (pane: "project" | "media" | "script" | "agent" | "history") => void;
  paneIcons: { script: string; project: string; media: string; agent: string; history: string; };
  saveState: SaveState;
  readOnly: boolean;
  workspaceClassName: string;
  before?: ReactNode;
  after?: ReactNode;
  children: ReactNode;
};

export const EditorShell = ({ server, projectOpen, setProjectOpen, sidebarIcon, projectPane, openProjectPane, paneIcons, saveState, readOnly, workspaceClassName, before, after, children }: EditorShellProps) => (
  <main className={`studio-shell sites-editor ${readOnly ? 'is-read-only' : ''}`}>
    {before}
    <div className={workspaceClassName}>
      <nav className="project-rail" aria-label="Project controls">
        <button aria-label="Back to Projects" title="Back to Projects" onClick={server.onExit}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H4v16h6M14 7l5 5-5 5M8 12h11" /></svg></button>
        <button aria-label={projectOpen ? 'Collapse project sidebar' : 'Expand project sidebar'} title={projectOpen ? 'Collapse project sidebar' : 'Expand project sidebar'} aria-expanded={projectOpen} onClick={() => setProjectOpen(value => !value)}>{sidebarIcon()}</button>
        {(['project','media','script','agent'] as const).map(pane => <button key={pane} className={projectOpen && projectPane === pane ? 'is-active' : ''} aria-label={`${pane[0].toUpperCase()+pane.slice(1)} controls`} title={pane[0].toUpperCase()+pane.slice(1)} aria-pressed={projectOpen && projectPane === pane} aria-expanded={projectOpen && projectPane === pane} onClick={() => openProjectPane(pane)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={paneIcons[pane]} /></svg>{pane === 'agent' && server.agentActive && <i className="agent-flag" aria-label="Agent changes" />}</button>)}
        <span className="rail-space" />
        <button aria-label="History controls" title="History" aria-pressed={projectOpen && projectPane === 'history'} aria-expanded={projectOpen && projectPane === 'history'} className={projectOpen && projectPane === 'history' ? 'is-active' : ''} disabled={!(projectOpen && projectPane === 'history') && (saveState.kind !== 'saved' || server.projectBusy)} onClick={() => openProjectPane('history')}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={paneIcons.history} /></svg></button>
        <b className="rail-brand">Eddy<span>.</span></b>
      </nav>
      {children}
    </div>
    {after}
  </main>
);
