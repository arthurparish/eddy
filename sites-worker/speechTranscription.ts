import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import { speechEngine, speechStatuses, transcriptionParameters, type SpeechSpan } from '../src/shared/speechTranscription';
import { ProjectStore, StoreError } from './projectStore';
import { BrowserOperations } from './browserOperations';

export function validateTranscription(value: any, payload: any) {
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const range = value?.provenance?.sourceRange;
  const validSpan = (s: any) => s && finite(s.startSeconds) && finite(s.endSeconds) && s.startSeconds >= range.startSeconds && s.endSeconds >= s.startSeconds && s.endSeconds <= range.endSeconds
    && typeof s.text === 'string' && s.text.trim().length > 0 && s.text.length <= 20_000 && s.confidence === undefined;
  if (!value || !speechStatuses.includes(value.status) || value.asset?.id !== payload.asset.id || value.asset?.url !== payload.asset.url || value.asset?.identity !== payload.asset.identity || value.asset?.size !== payload.asset.size || !/^[a-f0-9]{64}$/.test(value.asset?.sha256 ?? '')
    || JSON.stringify(value.provenance?.engine) !== JSON.stringify(speechEngine) || JSON.stringify(value.provenance?.parameters) !== JSON.stringify(payload.parameters) || value.provenance?.mediaUploadedToProvider !== false || value.provenance?.wordTiming !== 'estimated-attention-alignment'
    || !finite(value.durationSeconds) || value.durationSeconds < 0 || !range || range.startSeconds !== payload.parameters.startSeconds || !finite(range.endSeconds) || range.endSeconds < range.startSeconds || value.status !== 'corrupt-media' && range.endSeconds > value.durationSeconds || range.endSeconds - range.startSeconds > 120
    || !['corrupt-media'].includes(value.status) && range.endSeconds !== Math.min(payload.parameters.endSeconds ?? value.durationSeconds, value.durationSeconds)
    || typeof value.transcript !== 'string' || value.transcript.length > 30_000 || value.language?.code !== 'en' || value.language?.detected !== false
    || !Array.isArray(value.limitations) || value.limitations.some((s: unknown) => typeof s !== 'string') || !(value.failure === null || typeof value.failure === 'string')
    || ['words', 'segments', 'sentences', 'spokenRegions', 'silenceSeparatedRegions'].some(key => !Array.isArray(value[key]) || value[key].length > 5000 || value[key].some((s: SpeechSpan) => !validSpan(s)))
    || value.words.some((s: SpeechSpan, i: number) => s.confidence !== undefined || i > 0 && s.startSeconds < value.words[i - 1].startSeconds)
    || !Array.isArray(value.silenceRegions) || value.silenceRegions.some((s: any) => !finite(s.startSeconds) || !finite(s.endSeconds) || s.startSeconds < range.startSeconds || s.endSeconds < s.startSeconds || s.endSeconds > range.endSeconds)
    || !Array.isArray(value.provenance.completedRanges) || value.provenance.completedRanges.some((s: any) => !finite(s.startSeconds) || !finite(s.endSeconds) || s.startSeconds < range.startSeconds || s.endSeconds <= s.startSeconds || s.endSeconds > range.endSeconds)
    || ['no-audio', 'no-speech', 'provider-unavailable', 'unsupported-codec', 'unsupported-language', 'corrupt-media', 'failed'].includes(value.status) && (value.transcript || ['words', 'segments', 'sentences', 'spokenRegions', 'silenceSeparatedRegions'].some(key => value[key].length))
    || value.status === 'ok' && (!value.transcript || !value.segments.length)
    || new TextEncoder().encode(JSON.stringify(value)).length > 160_000) throw new StoreError(400, 'Browser returned invalid or oversized transcription evidence.');
  return value;
}
export async function transcribeSessionMedia(db: D1Database, bucket: R2Bucket, owner: string, session: any, input: Record<string, unknown>, authorize = () => {}) {
  if (typeof input.assetId !== 'string' || !/^[a-zA-Z0-9-]+$/.test(input.assetId)) throw new StoreError(400, 'Choose a project MP4 asset ID.');
  let parameters;
  try { parameters = transcriptionParameters(input); } catch (error) { throw new StoreError(400, String(error)); }
  const projects = new ProjectStore(db, bucket, owner, authorize), { object, contentType, size } = await projects.getAsset(session.project_id, input.assetId);
  await object.body.cancel();
  if (contentType !== 'video/mp4') throw new StoreError(415, 'Speech transcription supports existing MP4 project assets with a browser-decodable audio stream.');
  const payload = { task: 'transcribe', asset: { id: input.assetId, url: `/api/projects/${session.project_id}/assets/${input.assetId}`, identity: object.etag, size }, parameters, engine: speechEngine };
  const operations = new BrowserOperations(db, bucket, owner, undefined, undefined, undefined, authorize), id = await operations.create(session.id, 'analyze', payload);
  const result = await operations.wait(id, session.id);
  const current = await projects.getAsset(session.project_id, input.assetId); await current.object.body.cancel();
  if (current.object.etag !== payload.asset.identity) throw new StoreError(409, 'Media changed during transcription. Retry.');
  return result.analysis;
}
