import type { D1Database } from '@cloudflare/workers-types';
import { StoreError } from './storeError';
const wrapped = new WeakMap<object,D1Database>(), raw = new WeakMap<object,object>();
function failure(error: unknown): never {
  const message=String(error).match(/Quota reached:.*?administrator\./)?.[0];
  if(message)throw new StoreError(429,message);
  if(String(error).includes('Storage is offline for verified recovery'))throw new StoreError(503,'Storage is offline for verified recovery. Retry after recovery completes.');
  throw error;
}
// One adapter translates native transaction guards; no extra SQL or wrapper nesting.
export function storageDb(db:D1Database):D1Database {
  const existing=wrapped.get(db); if(existing)return existing;
  const statement=(value:any):any=>{
    const result=new Proxy(value,{get(target,key){
      if(key==='bind')return (...args:any[])=>statement(target.bind(...args));
      if(['run','all','first','raw'].includes(String(key)))return async (...args:any[])=>{try{return await target[key](...args);}catch(error){failure(error);}};
      const member=Reflect.get(target,key);return typeof member==='function'?member.bind(target):member;
    }});raw.set(result,value);return result;
  };
  const result=new Proxy(db,{get(target,key){
    if(key==='prepare')return (sql:string)=>statement(target.prepare(sql));
    if(key==='batch')return async (values:any[])=>{try{return await target.batch(values.map(s=>raw.get(s)??s) as any);}catch(error){failure(error);}};
    const member=Reflect.get(target,key);return typeof member==='function'?member.bind(target):member;
  }});
  wrapped.set(db,result);wrapped.set(result,result);return result;
}
