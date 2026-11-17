import { DOCUMENT_VERSION, type CompositionDocument } from './document';
import { readMigratedStorage } from '../shared/namespaceMigration';

export const PREVIEW_CHANNEL = 'eddy.preview.v1';

export const previewStorageKey = (projectId: string, sessionId: string) =>
  `eddy.preview.${encodeURIComponent(projectId)}.${encodeURIComponent(sessionId)}`;

export type PreviewState = {
  composition: CompositionDocument;
  frame: number;
  playing: boolean;
  playbackRate?: number;
  highlightedId?: string | null;
  auditionId?: string | null;
};

export type PreviewMessage =
  | { type: 'composition'; payload: PreviewState; sentAt: number }
  | { type: 'play'; frame: number; sentAt: number; rate: number }
  | { type: 'pause'; frame: number }
  | { type: 'seek'; frame: number }
  | { type: 'scrubStart'; frame: number }
  | { type: 'scrub'; frame: number }
  | { type: 'scrubEnd'; frame: number }
  | { type: 'rate'; rate: number; frame: number; sentAt: number; playing: boolean }
  | { type: 'sync'; frame: number; sentAt: number; playing: boolean; rate: number }
  | { type: 'close' }
  | { type: 'ready' }
  | { type: 'dock' }
  | { type: 'telemetry'; frame: number; playing: boolean; rate: number; projectId: string; counters: Record<string, number> }
  | { type: 'control'; action: 'play' | 'pause' | 'toggle' | 'seek' | 'scrubStart' | 'scrub' | 'scrubEnd' | 'rate'; frame?: number; rate?: number };

export const previewChannelName = (sessionId: string) => `${PREVIEW_CHANNEL}:${sessionId}`;

export const readPreviewState = (projectId: string, sessionId: string): PreviewState | null => {
  try {
    const raw = readMigratedStorage(localStorage, previewStorageKey(projectId, sessionId));
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<PreviewState>;
    // This is a scoped editor draft, not a publication. Unsaved edits may exceed save limits.
    return value.composition?.version === DOCUMENT_VERSION && value.composition.id === projectId
      && Array.isArray(value.composition.elements)
      && [value.composition.width, value.composition.height, value.composition.fps, value.composition.duration].every(n => Number.isFinite(n) && n > 0)
      && typeof value.frame === 'number' && Number.isFinite(value.frame)
      && typeof value.playing === 'boolean'
      ? value as PreviewState
      : null;
  } catch {
    return null;
  }
};

export const savePreviewState = (state: PreviewState, projectId: string, sessionId: string) => {
  try {
    localStorage.setItem(previewStorageKey(projectId, sessionId), JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
};
