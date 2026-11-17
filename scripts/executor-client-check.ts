import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-executor-client-'));
try {
  await build({ entryPoints: ['src/sites/executorClient.ts'], outfile: path.join(root, 'client.mjs'), bundle: true, platform: 'node', format: 'esm', plugins: [{ name: 'api', setup(p) { p.onResolve({ filter: /sessionClient$/ }, () => ({ path: 'api', namespace: 'test' })); p.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: 'export const sessionApi=(...args)=>globalThis.executorApi(...args);' })); } }] });
  const storage = new Map<string, string>(), events = new Map<string, () => void>();
  let tick: () => void = () => {}, visible = 'visible';
  const intervals: number[] = [];
  Object.assign(globalThis, {
    sessionStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
    document: { get visibilityState() { return visible; }, addEventListener: (event: string, fn: () => void) => events.set(event, fn), removeEventListener: (event: string) => events.delete(event) },
    window: { addEventListener: (event: string, fn: () => void) => events.set(event, fn), removeEventListener: (event: string) => events.delete(event) },
    setInterval: (fn: () => void, ms: number) => { intervals.push(ms); tick = fn; return 1; }, clearInterval: () => {}, setTimeout: () => 1, clearTimeout: () => {},
  });
  const { startExecutor } = await import(pathToFileURL(path.join(root, 'client.mjs')).href);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const calls: string[] = [], states: string[] = [];
  let changed = 0, executed = 0;
  const options = { capabilities: async () => { calls.push('capabilities'); return ['build', 'inspect']; }, execute: async () => { executed++; return { document: {} }; }, changed: async () => { changed++; }, state: (s: string) => states.push(s), available: () => true };
  const api = (fn: (route: string, data?: any) => Promise<any>) => { (globalThis as any).executorApi = async (route: string, data?: any) => { calls.push(data?.action ?? (data ? 'submit' : 'observe')); return fn(route, data); }; };
  const remember = () => storage.set('eddy.executor.test', JSON.stringify({ executorId: 'executor-1234567890', id: 'operation', attempt: 'attempt' }));
  const work = { id: 'operation', attempt: 'attempt', status: 'working', leaseUntil: Date.now() + 30_000, deadlineAt: Date.now() + 180_000, kind: 'build', payload: {} };

  remember(); api(async () => ({ status: 'done' }));
  let stop = startExecutor('test', options); await flush();
  assert.deepEqual(calls, ['resume']); assert.equal(executed, 0, 'Lost acknowledgement is reconciled before capability probing or execution.');
  assert.equal(states.at(-1), 'waiting for browser', 'An accepted receipt does not prove fresh dependencies are ready.'); stop();

  storage.clear(); calls.length = 0; states.length = 0; changed = 0;
  api(async () => ({ operations: [], version: 'unchanged' }));
  stop = startExecutor('test', options); await flush();
  for (let i = 0; i < 5; i++) { tick(); await flush(); }
  assert.equal(calls.filter(c => c === 'capabilities').length, 0, 'An empty queue must not load the compiler or renderer.');
  assert.ok(!states.includes('ready'), 'An idle unprobed browser must not advertise readiness.');
  assert.equal(calls.filter(c => c === 'observe').length, 6); assert.equal(changed, 1, 'Reconcile the initial observation once; unchanged idle observations never refresh source/build/history.');
  visible = 'hidden'; for (let i = 0; i < 20; i++) { tick(); await flush(); }
  assert.equal(calls.filter(c => c === 'observe').length, 6, 'Hidden idle executor has no scheduled requests.');
  stop(); visible = 'visible';

  storage.clear(); calls.length = 0; states.length = 0; executed = 0; visible = 'hidden';
  api(async (_route, data) => !data ? { operations: ['operation'], version: 'queued' } : data.action === 'claim' ? work : { status: 'done' });
  stop = startExecutor('test', { ...options, backgroundAvailable: () => true }); await flush();
  assert.equal(executed, 1, 'An open editor with an unfinished authoring run must pick up MCP work after the user switches back to chat.');
  assert.deepEqual(calls, ['observe', 'capabilities', 'claim', 'submit']);
  stop(); visible = 'visible';

  storage.clear(); calls.length = 0; states.length = 0; visible = 'hidden';
  let unfinished = true;
  api(async () => ({ operations: [], version: 'unchanged' }));
  stop = startExecutor('test', { ...options, backgroundAvailable: () => unfinished }); await flush();
  unfinished = false; tick(); await flush();
  assert.deepEqual(calls, ['observe'], 'An authoring run ending stops hidden executor observations.');
  stop(); visible = 'visible';

  storage.clear(); calls.length = 0; states.length = 0;
  let finishProbe!: (value: string[]) => void;
  api(async () => ({ operations: ['operation'], version: 'queued' }));
  stop = startExecutor('test', { ...options, capabilities: () => new Promise(resolve => { finishProbe = resolve; }) });
  await flush();
  stop(); finishProbe(['build']); await flush();
  assert.deepEqual(calls, ['observe'], 'An unmounted tab cannot claim after a late capability probe.');
  assert.ok(!states.includes('ready'));

  storage.clear(); calls.length = 0; states.length = 0; executed = 0;
  api(async (_route, data) => !data ? { operations: ['operation'], version: 'queued' } : data.action === 'claim' ? work : { status: 'done' });
  stop = startExecutor('test', { ...options, capabilities: () => new Promise(resolve => { finishProbe = resolve; }) });
  await flush();
  for (let i = 0; i < 5; i++) { tick(); await flush(); }
  assert.deepEqual(calls, ['observe'], 'Observations coalesce while dependencies load; the job stays unclaimed.');
  assert.equal(executed, 0); assert.ok(!states.includes('ready'));
  finishProbe(['build', 'inspect']); await flush();
  assert.equal(executed, 1); assert.deepEqual(calls, ['observe', 'claim', 'submit']); stop();

  storage.clear(); calls.length = 0; states.length = 0; executed = 0;
  let probes = 0;
  stop = startExecutor('test', { ...options, capabilities: async () => { if (++probes === 1) throw new Error('Transient dependency failure'); return ['build']; } });
  await flush();
  assert.equal(states.at(-1), 'build/render failure'); assert.deepEqual(calls, ['observe']);
  assert.ok(!states.includes('ready'));
  tick(); await flush();
  assert.equal(probes, 2); assert.equal(executed, 1, 'Loading failure leaves work available for the normal next observation.'); stop();

  storage.clear(); calls.length = 0; executed = 0;
  let cancelled = false;
  api(async (_route, data) => !data ? { operations: ['operation'], version: 'queued' } : cancelled ? { status: 'interrupted' } : work);
  stop = startExecutor('test', { ...options, capabilities: () => new Promise(resolve => { finishProbe = resolve; }) });
  await flush(); cancelled = true; finishProbe(['build']); await flush();
  assert.equal(executed, 0, 'A job cancelled during loading cannot execute from its old wake hint.'); stop();

  storage.clear(); calls.length = 0; states.length = 0;
  api(async () => ({ operations: ['operation'], version: 'queued' }));
  stop = startExecutor('test', { ...options, capabilities: () => new Promise(resolve => { finishProbe = resolve; }) });
  await flush(); visible = 'hidden'; finishProbe(['build']); await flush();
  assert.deepEqual(calls, ['observe']); assert.ok(!states.includes('ready'), 'A tab hidden during loading cannot claim or advertise ready capacity.');
  stop(); visible = 'visible';

  storage.clear(); calls.length = 0; executed = 0;
  let winner = '';
  api(async (_route, data) => {
    if (!data) return { operations: ['operation'], version: 'queued' };
    if (data.action === 'claim') { if (winner) return { status: 'working' }; winner = data.executorId; return work; }
    return { status: 'done' };
  });
  const stopFirst = startExecutor('test', options); storage.clear();
  const stopSecond = startExecutor('test', options); await flush();
  assert.equal(calls.filter(c => c === 'claim').length, 2); assert.equal(executed, 1, 'Both tabs may load; only the successful assignment executes.');
  stopFirst(); stopSecond();

  remember(); calls.length = 0; executed = 0;
  let reconciles = 0;
  api(async () => ++reconciles === 1 ? work : { status: 'interrupted' });
  stop = startExecutor('test', { ...options, capabilities: () => new Promise(resolve => { finishProbe = resolve; }) });
  await flush(); finishProbe(['build']); await flush();
  assert.deepEqual(calls, ['resume', 'resume']); assert.equal(executed, 0, 'A resumed assignment is revalidated after slow dependency loading.'); stop();

  remember(); calls.length = 0; states.length = 0; executed = 0; probes = 0;
  api(async (_route, data) => data.action === 'resume' ? work : { status: 'done' });
  stop = startExecutor('test', { ...options, capabilities: async () => { if (++probes <= 4) throw new Error('Transient resumed loading failure'); return ['build']; } });
  await flush();
  for (let i = 0; i < 3; i++) { tick(); await flush(); }
  assert.equal(executed, 0); assert.ok(!states.includes('ready'));
  tick(); await flush();
  assert.equal(executed, 1, 'Resumed dependency failures cannot exhaust the connection retry limit.'); stop();

  remember(); calls.length = 0; executed = 0;
  let accepted = false;
  api(async (_route, data) => {
    if (data.action === 'resume') return accepted ? { status: 'done' } : work;
    if (!data.action) { accepted = true; throw new Error('Lost successful response'); }
    throw new Error('Unexpected action: ' + data.action);
  });
  stop = startExecutor('test', options); await flush();
  assert.equal(executed, 1); assert.ok(states.includes('connection lost'));
  tick(); await flush(); assert.equal(executed, 1); assert.equal(calls.filter(c => c === 'submit').length, 1); assert.equal(calls.at(-1), 'resume'); stop();

  remember(); calls.length = 0;
  let finishOld!: (value: unknown) => void, resumed = 0;
  api(async (_route, data) => {
    if (data.action === 'resume') return ++resumed <= 2 ? work : { status: 'interrupted' };
    if (data.action === 'renew') throw Object.assign(new Error('Authority changed'), { status: 409 });
    throw new Error('Unexpected submission');
  });
  stop = startExecutor('test', { ...options, execute: () => new Promise(resolve => { finishOld = resolve; }) }); await flush();
  tick(); await flush(); tick(); await flush();
  finishOld({ document: { obsolete: true } }); await flush();
  assert.equal(calls.filter(c => c === 'submit').length, 0, 'Forgotten assignment cannot submit a late promise result.'); stop();

  remember(); calls.length = 0;
  api(async () => { throw Object.assign(new Error('Sign in'), { status: 401 }); });
  stop = startExecutor('test', options); await flush();
  for (let i = 0; i < 20; i++) { tick(); await flush(); }
  assert.equal(calls.length, 1); assert.equal(states.at(-1), 'authentication required'); stop();
  assert.ok(intervals.every(ms => ms === 10_000), 'Dependency loading must not add aggressive polling.');
  console.log('Executor client checks passed: background authoring dispatch, idle dependency isolation, queued/slow/retry loading, two-tab assignment, cancellation during loading, outcome-first reload, post-load reconciliation, lost acknowledgement, stale promises, auth stop, six idle observations/minute and no hidden executor requests without an unfinished run.');
} finally { await rm(root, { recursive: true, force: true }); }
