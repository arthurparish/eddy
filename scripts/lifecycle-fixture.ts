import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
// @ts-expect-error Disposable local runtime.
import { sitesRuntime } from '../scripts/sites-runtime.mjs';

export const proxy = (target: any, methods: Record<string, (...args: any[]) => any>) => new Proxy(target, { get(object, key) {
  if (typeof key === 'string' && methods[key]) return methods[key];
  const value = Reflect.get(object, key); return typeof value === 'function' ? value.bind(object) : value;
} });

export async function lifecycleFixture(bindings: Record<string, string> = {}, options = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'eddy-lifecycle-'));
  const runtime = await sitesRuntime(path.join(directory, 'data'), undefined, bindings, options);
  await build({ stdin: { contents: 'export { ProjectStore } from "./sites-worker/projectStore"; export { CompositionSessionStore, hash } from "./sites-worker/sessionStore"; export { BrowserOperations } from "./sites-worker/browserOperations";', resolveDir: process.cwd(), loader: 'ts' }, outfile: path.join(directory, 'stores.mjs'), bundle: true, platform: 'node', format: 'esm', plugins: [{ name: 'resources', setup(p) {
    p.onResolve({ filter: /^eddy:agent-resources$/ }, () => ({ path: 'resources', namespace: 'test' }));
    p.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: 'export const contract="",documentTypes="",documentDeclarations=[];' }));
  } }] });
  const stores = await import(pathToFileURL(path.join(directory, 'stores.mjs')).href);
  const db = await runtime.getD1Database('DB'), bucket = await runtime.getR2Bucket('BUCKET');
  const faultDb = (fault: { event?: boolean; lostBatch?: boolean; beforeBatch?: () => Promise<void>; beforeStatement?: (sql: string) => Promise<void>; lostStatement?: string }) => {
    const raw = new WeakMap();
    const wrap = (statement: any, sql: string): any => {
      const result: any = { bind: (...args: any[]) => wrap(statement.bind(...args), sql) };
      for (const method of ['run', 'all', 'first']) result[method] = async (...args: any[]) => {
        if (fault.event && sql.includes('INSERT INTO session_events')) throw new Error('Injected event failure');
        await fault.beforeStatement?.(sql);
        const value = await statement[method](...args);
        if (fault.lostStatement && method === 'run' && sql.includes(fault.lostStatement)) throw new Error('Injected lost statement acknowledgement');
        return value;
      };
      raw.set(result, statement); return result;
    };
    return proxy(db, { prepare: (sql: string) => wrap(db.prepare(sql), sql), batch: async (statements: any[]) => {
      await fault.beforeBatch?.();
      const result = await db.batch(statements.map(statement => raw.get(statement) ?? statement));
      if (fault.lostBatch) throw new Error('Injected lost D1 response');
      return result;
    } });
  };
  return { ...stores, directory, runtime, db, bucket, faultDb, async close() {
    await runtime.dispose();
    assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep + 'eddy-lifecycle-'));
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } };
}
