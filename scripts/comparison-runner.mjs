import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadAdapter, policy } from './comparison-runtime.mjs';
import { startRunBridge } from './comparison-mcp-bridge.mjs';

async function readTicket() {
  const stdin = process.stdin, raw = stdin.isTTY && typeof stdin.setRawMode === 'function', priorRaw = stdin.isRaw;
  if (raw) stdin.setRawMode(true);
  console.log('Ready for comparison ticket JSON on stdin (input is hidden).');
  try {
    return await new Promise((resolve, reject) => {
      let value = '';
      const done = (error) => { stdin.off('data', data); stdin.off('end', end); stdin.pause(); error ? reject(error) : resolve(value.split(/\r?\n/)[0]); };
      const data = chunk => { const text = String(chunk); if (text.includes('\u0003')) { done(new Error('Runner cancelled.')); return; } value += text; if (value.length > 4096) done(new Error('Invalid runner ticket.')); else if (/[\r\n]/.test(value)) done(); };
      const end = () => done();
      stdin.setEncoding('utf8'); stdin.on('data', data); stdin.once('end', end); stdin.resume();
    });
  } finally { if (raw) stdin.setRawMode(Boolean(priorRaw)); }
}

// Runs one prepared batch (a round of 1–16 takes): one isolated agent process per take, each reaching only its own run through a loopback MCP bridge.
export async function runComparison(ticket, { adapter, home, signal, log = console.log, skipAuth = false } = {}) {
  adapter ??= await loadAdapter();
  home ??= adapter.profileHome();
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'eddy-comparison-'));
  const controller = new AbortController();
  const abort = () => controller.abort(); signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  let monitor;
  try {
    await adapter.checkProfile?.(home);
    let url;
    try { url = new URL(ticket.url); }
    catch { throw new Error('Invalid runner ticket. Pass one complete JSON line on stdin.'); }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)) || url.username || url.password || url.search || url.hash || !/^\/api\/comparison-runner\/[a-zA-Z0-9-]+$/.test(url.pathname) || !/^[a-f0-9]{64}$/.test(ticket.token)) throw new Error('Invalid runner ticket.');
    const api = async (target, token, data) => {
      const response = await fetch(target, { method: data === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: data === undefined ? undefined : JSON.stringify(data), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(200_000)]), redirect: 'error' });
      if (response.headers.get('content-type')?.includes('text/event-stream')) {
        const text = await response.text(), line = text.split('\n').find(line => line.startsWith('data: '));
        if (!response.ok || !line) throw new Error('Inspection response failed.'); return JSON.parse(line.slice(6));
      }
      const result = await response.json(); if (!response.ok) throw Object.assign(new Error(result.error ?? `Eddy request failed (${response.status}).`), { status: response.status }); return result;
    };
    const manifest = await api(url + '/manifest', ticket.token);
    if (!manifest.runs.length || manifest.runs.length > 16 || new Set(manifest.runs.map(run => run.id)).size !== manifest.runs.length || !Array.isArray(manifest.tools)) throw new Error('Invalid round assignment: expected 1–16 distinct runs.');
    if (!skipAuth && adapter.status && !(await adapter.status(home)).signedIn) throw new Error(`The dedicated ${adapter.id} comparison profile needs a one-time sign-in. Run: node comparison-runner.mjs --login`);
    const described = await adapter.describe?.() ?? { runtime: adapter.id };
    // Resolve every assignment before launching any of them; reject unsupported settings up front.
    const selected = manifest.runs.map(run => {
      const model = run.configuration.model || adapter.defaultModel, thinking = run.configuration.thinking || adapter.defaultThinking;
      if (adapter.models && !adapter.models.includes(model)) throw new Error(`Unsupported model for ${adapter.id}: ${model}. No runs were launched.`);
      if (adapter.thinkingLevels && !adapter.thinkingLevels.includes(thinking)) throw new Error(`Unsupported thinking level for ${adapter.id}: ${thinking}. Use one of ${adapter.thinkingLevels.join(', ')}. No runs were launched.`);
      return { ...run, model, thinking };
    });
    const qualified = new Map();
    for (const run of selected) {
      const key = `${run.model}/${run.thinking}`;
      if (!qualified.has(key)) { qualified.set(key, await adapter.qualify({ tools: manifest.tools, model: run.model, thinking: run.thinking })); log(`Isolation qualified: ${key}`); }
    }
    log(`Starting ${manifest.runs.length} independent ${adapter.id} agents. Keep Eddy running so builds and previews have an executor.`);
    let monitoring = false;
    monitor = setInterval(async () => {
      if (monitoring || controller.signal.aborted) return; monitoring = true;
      try { await api(url + '/alive', ticket.token); }
      catch (error) { if ([401, 403, 409].includes(error.status)) controller.abort(); }
      finally { monitoring = false; }
    }, 5000); monitor.unref();
    const records = [];
    const result = await Promise.allSettled(selected.map(async run => {
      const record = { id: run.id, adapter: adapter.id, model: run.model, thinking: run.thinking, appliedModel: null, status: run.status, startedAt: null, endedAt: null, wallClockMs: null, tools: [], usage: null, cost: null, error: null }; records.push(record);
      if (['completed', 'cancelled'].includes(run.status)) return;
      const endpoint = new URL(`/api/comparison-run/${run.id}`, url.origin).href, cwd = path.join(workspace, run.id); await mkdir(cwd);
      let started = false, bridge; const began = Date.now(); record.startedAt = new Date(began).toISOString();
      const redact = error => String(error?.message ?? error).split(run.token).join('[redacted]').split(ticket.token).join('[redacted]').slice(0, 1000);
      try {
        await api(endpoint + '/start', run.token, { model: run.model, thinking: run.thinking, runtime: `${adapter.id}|${described.runtime}|policy=${policy}|q=${qualified.get(`${run.model}/${run.thinking}`)}` }); started = true;
        bridge = await startRunBridge({ tools: manifest.tools, call: async (name, args) => {
          const began = Date.now(), measurement = { name, roundTripMs: 0, outcome: 'error' }; record.tools.push(measurement);
          try {
            const packet = await api(endpoint + '/tool', run.token, { name, arguments: args });
            if (packet.error) throw new Error('Assigned tool failed.'); measurement.outcome = packet.result.isError ? 'error' : 'success'; return packet.result;
          } finally { measurement.roundTripMs = Date.now() - began; }
        } });
        const applied = await adapter.compose({ mcpUrl: bridge.url, cwd, home, tools: manifest.tools, model: run.model, thinking: run.thinking, signal: controller.signal });
        record.appliedModel = applied?.model ?? null; record.usage = applied?.usage ?? null; record.cost = applied?.cost ?? null;
        const packet = await api(endpoint + '/tool', run.token, { name: 'eddy_session_status', arguments: {} });
        const status = JSON.parse(packet.result.content.find(item => item.type === 'text').text).status;
        if (status !== 'completed') throw new Error('Agent finished without completing its output.');
        record.status = 'completed'; log(`Completed ${run.id}`);
      } catch (error) {
        record.status = controller.signal.aborted ? 'cancelled' : 'failed';
        record.error = redact(error);
        // Best effort after cancellation; grants may already have been revoked by the UI.
        if (started) await fetch(endpoint + '/error', { method: 'POST', headers: { Authorization: `Bearer ${run.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ error: record.error }), redirect: 'error', signal: AbortSignal.timeout(10_000) }).catch(() => {});
        throw new Error(`Run ${run.id} failed: ${record.error}`);
      } finally { await bridge?.close(); record.endedAt = new Date().toISOString(); record.wallClockMs = Date.now() - began; }
    }));
    const failed = result.filter(entry => entry.status === 'rejected');
    for (const entry of failed) log(entry.reason.message);
    log(`Batch finished: ${manifest.runs.length - failed.length} successful or previously terminal, ${failed.length} failed. Results remain in Eddy.`);
    const cost = records.every(record => record.cost) ? { usd: records.reduce((sum, record) => sum + record.cost.usd, 0), basis: records[0]?.cost.basis } : null;
    return { adapter: adapter.id, runtime: described.runtime, policy, qualifications: Object.fromEntries(qualified), failed: failed.length, runs: records, cost };
  } finally { clearInterval(monitor); signal?.removeEventListener('abort', abort); await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const controller = new AbortController(); process.once('SIGINT', () => controller.abort()); process.once('SIGTERM', () => controller.abort());
  try {
    const adapter = await loadAdapter(), home = adapter.profileHome();
    if (process.argv.includes('--login')) process.exitCode = await adapter.login(home);
    else if (process.argv.includes('--status')) console.log(JSON.stringify({ adapter: adapter.id, home, ...(await adapter.describe?.()), ...(await adapter.status?.(home)) }, null, 2));
    else {
      // Local single-owner Eddy: fetch the coordinator ticket directly so the token never leaves this process.
      const batch = process.argv[process.argv.indexOf('--batch') + 1], origin = process.env.EDDY_ORIGIN ?? `http://127.0.0.1:${process.env.EDDY_PORT || 4174}`;
      let ticket;
      if (process.argv.includes('--batch')) {
        if (!/^[a-zA-Z0-9-]+$/.test(batch ?? '')) throw new Error('Usage: node scripts/comparison-runner.mjs --batch <comparison-id>');
        const response = await fetch(`${origin}/api/comparisons/${batch}/runner`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}', redirect: 'error' });
        const value = await response.json(); if (!response.ok) throw new Error(value.error ?? `Could not obtain a runner ticket (${response.status}).`);
        ticket = { url: `${origin}/api/comparison-runner/${batch}`, token: value.token };
      } else ticket = JSON.parse(await readTicket());
      const result = await runComparison(ticket, { adapter, home, signal: controller.signal });
      if (result.failed) process.exitCode = 1;
    }
  } catch (error) { console.error(error.message ?? 'Comparison runner failed.'); process.exitCode = 1; }
}
