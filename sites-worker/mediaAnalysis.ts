import { analysisParameters, cueTypes, mapMediaCue, mediaAnalysisVersion, type AnalysisParameters, type MediaCue } from '../src/shared/mediaCues';
import { ProjectStore, StoreError } from './projectStore';
import { CompositionSessionStore } from './sessionStore';
import { BrowserOperations } from './browserOperations';
import type { D1Database, R2Bucket } from '@cloudflare/workers-types';

export async function mediaAnalysisInput(projects: ProjectStore, projectId: string, input: Record<string, unknown>) {
  if (typeof input.assetId !== 'string' || !/^[a-zA-Z0-9-]+$/.test(input.assetId)) throw new StoreError(400, 'Choose a project MP4 asset ID.');
  let parameters: AnalysisParameters;
  try { parameters = analysisParameters(input); } catch (error) { throw new StoreError(400, String(error)); }
  const { object, contentType, size } = await projects.getAsset(projectId, input.assetId);
  await object.body.cancel();
  if (contentType !== 'video/mp4') throw new StoreError(415, 'Media timing analysis requires an MP4 project asset.');
  return { asset: { id: input.assetId, url: `/api/projects/${projectId}/assets/${input.assetId}`, identity: object.etag, size }, parameters };
}
export function validateMediaAnalysis(value: any, payload: any) {
  const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  if (!value || value.asset?.id !== payload.asset.id || value.asset?.url !== payload.asset.url || value.asset?.identity !== payload.asset.identity || !/^[a-f0-9]{64}$/.test(value.asset?.sha256 ?? '')
    || value.provenance?.version !== mediaAnalysisVersion || JSON.stringify(value.provenance?.parameters) !== JSON.stringify(payload.parameters)
    || !number(value.metadata?.durationSeconds) || value.metadata.durationSeconds <= 0 || !number(value.metadata.width) || !number(value.metadata.height) || typeof value.metadata.audioPresent !== 'boolean'
    || !Array.isArray(value.cues) || value.cues.length > payload.parameters.maxCandidates || value.counts?.returned !== value.cues.length
    || value.cues.some((c: any) => !cueTypes.includes(c?.type) || !number(c.timeSeconds) || c.sourceTimeSeconds !== c.timeSeconds || c.timeSeconds < payload.parameters.startSeconds || c.timeSeconds >= Math.min(value.metadata.durationSeconds, payload.parameters.endSeconds ?? Infinity)
      || !number(c.strength) || c.strength < 0 || c.strength > 1 || !number(c.confidence) || c.confidence < 0 || c.confidence > 1 || !c.metadata || typeof c.metadata !== 'object')
    || new TextEncoder().encode(JSON.stringify(value)).length > 160_000) throw new StoreError(400, 'Browser analysis returned invalid or oversized cue evidence.');
  return value;
}
export async function analyzeSessionMedia(db: D1Database, bucket: R2Bucket, owner: string, session: any, input: any, authorize = () => {}) {
  const projects = new ProjectStore(db, bucket, owner, authorize), sessions = new CompositionSessionStore(db, bucket, owner, authorize);
  const payload = await mediaAnalysisInput(projects, session.project_id, input);
  const built = session.value.buildId && session.value.builtSourceRevision === session.value.sourceRevision ? await sessions.buildView(session.id, session.value.buildId) : null;
  if (input.elementId !== undefined && (typeof input.elementId !== 'string' || !built || !built.document.elements.some(e => e.id === input.elementId && e.kind === 'video' && e.videoAppearance?.src === payload.asset.url))) throw new StoreError(400, 'Build a current Video using this asset before requesting elementId mapping.');
  const operations = new BrowserOperations(db, bucket, owner, undefined, undefined, undefined, authorize);
  const id = await operations.create(session.id, 'analyze', payload);
  const result = await operations.wait(id, session.id);
  const { object } = await projects.getAsset(session.project_id, payload.asset.id); await object.body.cancel();
  if (object.etag !== payload.asset.identity) throw new StoreError(409, 'Media changed during analysis. Retry.');
  const cues = result.analysis.cues.map((cue: MediaCue) => ({ ...cue, frame: built ? Math.round(cue.sourceTimeSeconds * built.document.fps) : null,
    ...(input.elementId ? { mapping: mapMediaCue(built!.document, input.elementId, cue.sourceTimeSeconds) } : {}) }));
  return { ...result.analysis, cues, composition: built ? { buildId: built.id, fps: built.document.fps, frameMeaning: 'frame is source timestamp at composition fps; mapping.compositionFrame includes the Video offset/range' } : null };
}
