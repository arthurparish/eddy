import type { CompositionDocument } from './document';
import { validateDocument } from '../shared/documentValidation';

export type ProjectSnapshot = {
  format: 'eddy-project-snapshot';
  formatVersion: 1;
  snapshotId: string;
  projectId: string;
  projectTitle: string;
  baseSourceRevision: number | null;
  exportedAt: string;
  document: CompositionDocument;
  assets?: import('./portableAssets').PortableAsset[];
};

export const isCompositionDocument = (value: unknown): value is CompositionDocument => {
  try { validateDocument(value); return true; } catch { return false; }
};

export const createProjectSnapshot = (input: Pick<ProjectSnapshot, 'projectId' | 'projectTitle' | 'baseSourceRevision' | 'document'>): ProjectSnapshot => ({
  ...input,
  format: 'eddy-project-snapshot', formatVersion: 1,
  snapshotId: crypto.randomUUID(), exportedAt: new Date().toISOString(),
  document: { ...input.document, name: input.projectTitle },
});

export const parseProjectSnapshot = (raw: string, expectedProjectId: string): ProjectSnapshot => {
  const value = JSON.parse(raw);
  // Immutable downloaded snapshots are converted in memory; the original file stays unchanged.
  if (value?.format === 'kinemotion-project-snapshot') value.format = 'eddy-project-snapshot';
  if (!value || value.format !== 'eddy-project-snapshot' || value.formatVersion !== 1) throw new Error('Choose a current Eddy project snapshot.');
  if (value.projectId !== expectedProjectId) throw new Error('This snapshot belongs to a different project. Import it from the project library.');
  if (typeof value.snapshotId !== 'string' || !value.snapshotId || typeof value.exportedAt !== 'string' || !Number.isFinite(Date.parse(value.exportedAt))
    || !(value.baseSourceRevision === null || Number.isSafeInteger(value.baseSourceRevision))) throw new Error('Invalid project snapshot metadata.');
  validateDocument(value.document);
  const projectTitle = typeof value.projectTitle === 'string' && value.projectTitle.trim() ? value.projectTitle.trim() : value.document.name;
  return { ...value, projectTitle, document: { ...value.document, name: projectTitle } };
};

export const projectSnapshotFilename = (projectId: string, exportedAt: string) => {
  const name = projectId.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 96) || 'project';
  const timestamp = new Date(exportedAt).toISOString().replace(/\.\d{3}Z$/, '').replace('T', '-').replace(/:/g, '');
  return `${name}-${timestamp}.eddy.json`;
};
