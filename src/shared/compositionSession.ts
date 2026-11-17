import type { CompositionDocument } from '../editor/document';

export type CompositionSessionStatus = 'pending' | 'active' | 'completed' | 'cancelled' | 'interrupted';
export type HardConstraints = Partial<Pick<CompositionDocument, 'width' | 'height' | 'fps' | 'duration'>> & { requiredText?: string[] };
export type ProjectContext = {
  projectBrief: string | null;
  hardConstraints: HardConstraints;
  brandContext: { name: string; guidance: string; assets: string[] } | null;
};
export type CompositionSessionView = ProjectContext & {
  id: string; projectId: string; title: string; status: CompositionSessionStatus;
  version: number; baseProjectRevision: number | null; sourceRevision: number;
  committedBaselineRevision?: number | null; projectUrl?: string;
  buildId: string | null; builtSourceRevision: number | null;
  request: string; benchmark: boolean;
  startedAt?: string; updatedAt?: string;
};
export type SourceSnapshot = { revision: number; hash: string; files: Record<string, string> };
export type BuildView = { id: string; sourceRevision: number; sourceHash: string; documentHash: string; document: CompositionDocument };
export type SessionEvent = { at: string; event: string; sourceRevision?: number; buildId?: string | null; details?: unknown };
export const isSessionOpen = (status: CompositionSessionStatus) => !['completed', 'cancelled'].includes(status);
export function blankDocument(id: string, title: string): CompositionDocument {
  return { version: 1, audioEnabled: true, id, name: title, presetName: title, width: 1920, height: 1080, frameOriginX: 0, frameOriginY: 0, fps: 30, duration: 300, background: '#ffffff', elements: [], paths: [], sourceRevision: 0 };
}
export function sourceForDocument(document: CompositionDocument): Record<string, string> {
  return { 'baseline.json': JSON.stringify(document), 'project.ts': "import baseline from './baseline.json';\nimport type { CompositionDocument } from './sdk/document';\nexport const projectDefinition = { createDocument: (): CompositionDocument => structuredClone(baseline) as CompositionDocument };\n" };
}
export const SOURCE_BYTE_LIMIT = 900_000;
export function validateSourceFiles(input: unknown): Record<string, string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Provide project source files.');
  const files = Object.fromEntries(Object.entries(input).sort(([a], [b]) => a.localeCompare(b)));
  if (!Object.hasOwn(files, 'project.ts') || Object.keys(files).length > 100) throw new Error('Provide project.ts and at most 100 source files.');
  for (const [name, contents] of Object.entries(files)) {
    if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.(?:ts|json)$/.test(name) || name.startsWith('sdk/') || typeof contents !== 'string') throw new Error(`Unsupported source file: ${name}`);
  }
  if (new TextEncoder().encode(JSON.stringify(files)).length > SOURCE_BYTE_LIMIT) throw new Error('Source snapshot exceeds 900 KB.');
  return files;
}
export function validateProjectContext(input: Partial<ProjectContext>): ProjectContext {
  const { projectBrief = null, hardConstraints = {}, brandContext = null } = input;
  if (projectBrief !== null && (typeof projectBrief !== 'string' || projectBrief.length > 30_000)) throw new Error('Invalid project brief.');
  if (!hardConstraints || typeof hardConstraints !== 'object' || Array.isArray(hardConstraints)) throw new Error('Invalid hard constraints.');
  for (const [key, value] of Object.entries(hardConstraints)) {
    if (key === 'requiredText') { if (!Array.isArray(value) || value.some(v => typeof v !== 'string')) throw new Error('Invalid required text.'); }
    else if (!['width', 'height', 'fps', 'duration'].includes(key) || typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`Invalid hard constraint: ${key}`);
  }
  if (brandContext !== null && (typeof brandContext !== 'object' || typeof brandContext.name !== 'string' || typeof brandContext.guidance !== 'string' || !Array.isArray(brandContext.assets) || brandContext.assets.some(a => typeof a !== 'string'))) throw new Error('Invalid brand context.');
  return { projectBrief, hardConstraints, brandContext };
}
export function checkHardConstraints(document: CompositionDocument, constraints: HardConstraints) {
  for (const key of ['width', 'height', 'fps', 'duration'] as const) if (constraints[key] !== undefined && document[key] !== constraints[key]) throw new Error(`Hard constraint: ${key} must be ${constraints[key]}.`);
  for (const text of constraints.requiredText ?? []) if (!document.elements.some(e => e.kind === 'text' && e.text === text)) throw new Error(`Hard constraint: missing required text ${JSON.stringify(text)}.`);
}
