import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import { ProjectStore, StoreError } from './projectStore';
import { BrowserOperations } from './browserOperations';
import { mediaAnalysisInput } from './mediaAnalysis';
import { isAudioType } from '../src/shared/audio';

export async function validateAudioExtraction(value: any, payload: any, projects: ProjectStore, projectId: string) {
  if (!value || value.source?.id !== payload.asset.id || value.source?.identity !== payload.asset.identity || value.source?.url !== payload.asset.url
    || typeof value.asset?.id !== 'string' || !/^[a-zA-Z0-9-]+$/.test(value.asset.id) || value.asset.url !== `/api/projects/${projectId}/assets/${value.asset.id}`) throw new StoreError(400,'Audio extraction returned an invalid source or asset.');
  const asset=await projects.getAsset(projectId,value.asset.id);await asset.object.body.cancel();
  const metadata=await projects.assetInfo(projectId,value.asset.id);
  if (!isAudioType(asset.contentType) || !metadata || !/^[a-f0-9]{64}$/.test(metadata.sha256) || !Number.isFinite(metadata.durationSeconds)) throw new StoreError(400,'Extraction requires verified project audio.');
  return {source:payload.asset,asset:{id:value.asset.id,url:value.asset.url,content_type:asset.contentType,size:asset.size,metadata}};
}

export async function extractSessionAudio(db: D1Database,bucket: R2Bucket,owner: string,session: any,input: any,authorize=()=>{}) {
  const projects=new ProjectStore(db,bucket,owner,authorize);
  const {asset}=await mediaAnalysisInput(projects,session.project_id,{assetId:input.assetId});
  const operations=new BrowserOperations(db,bucket,owner,undefined,undefined,undefined,authorize);
  const id=await operations.create(session.id,'analyze',{task:'extract-audio',asset});
  const result=await operations.wait(id,session.id);
  return result.analysis;
}
