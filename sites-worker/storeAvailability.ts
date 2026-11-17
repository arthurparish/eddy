import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import { StoreError } from './storeError';
export const recoveryAvailabilityKey = 'store-recovery/availability';
// Resolve a missing control marker once; subsequent idle observations use only R2.
export async function executorAvailability(db:D1Database,bucket:R2Bucket, mapping:string|undefined) {
  let marker=await bucket.get(recoveryAvailabilityKey);
  if(!marker) {
    const gate=await db.prepare('SELECT generation,(SELECT mutations_enabled FROM store_maintenance WHERE id=1) ready,(SELECT restore_evidence FROM store_maintenance WHERE id=1) evidence FROM store_generation').first<{generation:number;ready:number;evidence:string|null}>();
    if(gate?.generation!==1 || gate.ready!==1 || !await restoredConfiguration(gate.evidence,mapping,'site')) throw new StoreError(503,'Current workspace identity configuration requires recovery verification.');
    const control=gate.evidence?{verified:true,siteMappingHash:JSON.parse(gate.evidence).siteMappingHash}:{ordinary:true,verified:true};
    await bucket.put(recoveryAvailabilityKey,JSON.stringify(control),{onlyIf:{etagDoesNotMatch:'*'}});
    marker=await bucket.get(recoveryAvailabilityKey);
    if(!marker)throw new StoreError(503,'Recovery availability control could not be reconciled.');
  }
  const evidence=await marker.text();
  let ordinary=false;try{const value=JSON.parse(evidence);ordinary=value.ordinary===true && value.verified===true;}catch{}
  if(!ordinary && (!evidence || !await restoredConfiguration(evidence,mapping,'site'))) throw new StoreError(503,'Current workspace identity configuration requires recovery verification.');
}
// Restored resources must use the independently verified current identity configuration.
export async function restoredConfiguration(evidence: string | null, mapping: string | undefined, channel: 'site'|'mcp', trust?: { issuer?: string; audience?: string; jwksUrl?: string }) {
  if (!evidence) return true;
  try {
    const result = JSON.parse(evidence);
    if (!result.verified) return false;
    const owners = JSON.parse(mapping ?? 'null');
    if (!owners || typeof owners !== 'object' || Array.isArray(owners)) return false;
    const digest = async (text: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(b=>b.toString(16).padStart(2,'0')).join('');
    return await digest(JSON.stringify(Object.entries(owners).sort(([a],[b])=>a.localeCompare(b)))) === result[channel+'MappingHash']
      && (channel === 'site' || await digest(JSON.stringify(trust)) === result.trustHash);
  } catch { return false; }
}
