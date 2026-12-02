import type { ReactNode } from 'react';
import type { PlayerRef } from '@remotion/player';
import type { CompositionDocument, CompositionElement } from './document';
import type { EditorMediaContext } from './mediaActions';

// Editor types shared by App and the components split out of it.
export type ConvertibleKind = Exclude<CompositionElement['kind'], 'group'>;
export type ServerWorkspace = { projectTitle?: string; workspaceRevision: number; committedRevision: number | null; workingRevision: number | null; currentRunId: string | null; workingDirty: boolean; sourceRevision: number; document: CompositionDocument };
export type EditorPreviewHandle = { document: CompositionDocument; viewKey?: string; player: PlayerRef; element: HTMLDivElement; seek: (frame: number) => void; play: () => void; pause: () => void };
export type EditorServerProps = {
  initialWorkspace: ServerWorkspace;
  userId: string;
  readOnly: boolean;
  onExit: () => void;
  onLockLost: (message: string) => void;
  onWorkspaceRevisionChange: (revision: number, savedDocument: CompositionDocument, state: Pick<ServerWorkspace, 'workingRevision' | 'committedRevision' | 'workingDirty'>) => void;
  onSaveStateChange: (saved: boolean) => void;
  onNewProject: () => void;
  onImportProject: () => void;
  exportPanel: ReactNode;
  mediaPanel: ReactNode | ((context: EditorMediaContext) => ReactNode);
  onCreateCheckpoint?: () => Promise<void>;
  historyPanel: ReactNode;
  onPaneChange: (pane: 'project' | 'media' | 'script' | 'agent' | 'history') => void;
  agentActive: boolean;
  projectBusy: boolean;
  viewStatus?: ReactNode;
  onShowHistory: () => void;
  uploadImage: (file: File) => Promise<string>;
  // Which view the editor opens in, and how it opens another project (a take) in a given view.
  initialView?: 'takes' | 'tweak';
  onOpenProject?: (projectId: string, view: 'takes' | 'tweak') => void;
};

export type SaveStateKind = 'saved' | 'saving' | 'network' | 'auth' | 'lock-lost' | 'conflict' | 'server-error';
export type SaveState = { kind: SaveStateKind; label: string; detail?: string };
