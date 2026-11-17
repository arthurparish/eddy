import { StoreError } from './storeError';
import type { D1Database } from '@cloudflare/workers-types';
export type Operation='save'|'build'|'render'|'browser-operation'|'retention'|'reclamation'|'quota'|'session-event'|'session-wake';
type Attribution={operation:Operation;ownerId:string|null;projectId:string|null;sessionId?:string;failure?:string;elapsedMs?:number;bytes?:number;count?:number;outcome?:'accepted'|'failed'|'pending'|'uncertain'};
export function operational(value:Attribution) {
  // Explicit allowlist: never serialize arbitrary errors, requests, source, documents or titles.
  const {operation,ownerId,projectId,sessionId,failure,elapsedMs,bytes,count,outcome}=value;
  const line=JSON.stringify({metric:'storage-operation',operation,ownerId,projectId,sessionId,failure,elapsedMs,bytes,count,outcome});
  if(failure)console.warn(line);else console.info(line);
}
export const failureClass=(error:unknown)=>error instanceof StoreError?error.status===429?'quota-rejection':error.status===409||error.status===423?'authority-conflict':error.status===401||error.status===403?'authorization':error.status===503?'storage-unavailable':'validation':'storage-failure';
export async function requestFailure(db:D1Database|null,ownerId:string|null,projectId:string|null,sessionId:string|undefined,operation:Operation,error:unknown) {
  if(db && !projectId && sessionId && ownerId)projectId=(await db.prepare('SELECT s.project_id FROM composition_sessions s JOIN projects p ON p.id=s.project_id WHERE s.id=? AND p.owner_id=?').bind(sessionId,ownerId).first<{project_id:string}>().catch(()=>null))?.project_id??null;
  const failure=failureClass(error);operational({operation:failure==='quota-rejection'?'quota':operation,ownerId,projectId,sessionId,failure,outcome:'failed'});
}
export async function tracked<T>(operation:Operation,ownerId:string,projectId:string|null,work:()=>Promise<T>):Promise<T> {
  const start=Date.now();
  try {const value=await work();operational({operation,ownerId,projectId,outcome:'accepted',elapsedMs:Date.now()-start});return value;}
  catch(error){const failure=failureClass(error);operational({operation:failure==='quota-rejection'?'quota':operation,ownerId,projectId,failure,outcome:'failed',elapsedMs:Date.now()-start});throw error;}
}
