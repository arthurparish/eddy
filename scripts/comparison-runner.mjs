import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { catalogueSnapshot, compose, defaultModel, environment, executable, qualify } from './comparison-runtime.mjs';

const profile = () => path.resolve(process.env.EDDY_COMPARISON_HOME ?? path.join(os.homedir(), '.codex-eddy-comparisons'));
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
export async function runComparison(ticket, { home = profile(), signal, provider, log = console.log } = {}) {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'eddy-comparison-'));
  const controller = new AbortController();
  const abort = () => controller.abort(); signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  let monitor;
  try {
    await mkdir(home, { recursive: true }); const codex = await executable();
    const config = await readFile(path.join(home, 'config.toml'), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
    if (config.trim()) throw new Error('The dedicated comparison profile contains custom configuration. Choose a new empty EDDY_COMPARISON_HOME and sign in there; user settings and connectors cannot be inherited.');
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
    if (manifest.runs.length !== 9 || new Set(manifest.runs.map(run => run.id)).size !== 9 || !Array.isArray(manifest.tools)) throw new Error('Invalid nine-run assignment.');
    if (!provider) await promisify(execFile)(codex, ['login', 'status'], { cwd: workspace, env: environment(home), windowsHide: true }).catch(() => { throw new Error('The dedicated runner profile needs a one-time sign-in. Run: node comparison-runner.mjs --login'); });
    const catalogue = path.join(workspace, 'models.json'), snapshot = await catalogueSnapshot(codex, home, workspace, catalogue);
    const selected = manifest.runs.map(run => {
      const model = run.configuration.model || defaultModel, metadata = snapshot.catalogue.models.find(entry => entry.slug === model);
      const thinking = run.configuration.thinking || metadata?.default_reasoning_level;
      if (!metadata || !metadata.supported_reasoning_levels?.some(entry => entry.effort === thinking)) throw new Error(`Unsupported model/thinking configuration: ${model} / ${thinking ?? '(default)'}. No runs were launched.`);
      return { ...run, model, thinking };
    });
    const qualified = new Map();
    for (const run of selected) {
      const key = `${run.model}/${run.thinking}`;
      if (!qualified.has(key)) { qualified.set(key, await qualify({ codex, home, catalogue, model: run.model, thinking: run.thinking, tools: manifest.tools })); log(`Isolation qualified: ${key}`); }
    }
    log('Starting nine independent agents. The comparison browser executor must remain running.');
    let monitoring = false;
    monitor = setInterval(async () => {
      if (monitoring || controller.signal.aborted) return; monitoring = true;
      try { await api(url + '/alive', ticket.token); }
      catch (error) { if ([401, 403, 409].includes(error.status)) controller.abort(); }
      finally { monitoring = false; }
    }, 5000); monitor.unref();
    const records = [];
    const result = await Promise.allSettled(selected.map(async run => {
      const record = { id: run.id, model: run.model, thinking: run.thinking, status: run.status, startedAt: null, endedAt: null, wallClockMs: null, tools: [], error: null }; records.push(record);
      if (['completed', 'cancelled'].includes(run.status)) return;
      const endpoint = new URL(`/api/comparison-run/${run.id}`, url.origin).href, cwd = path.join(workspace, run.id); await mkdir(cwd);
      let started = false; const began = Date.now(); record.startedAt = new Date(began).toISOString();
      try {
        await api(endpoint + '/start', run.token, { model: run.model, thinking: run.thinking, runtime: `${snapshot.version}|policy=1|catalog=${snapshot.hash}|q=${qualified.get(`${run.model}/${run.thinking}`)}` }); started = true;
        await compose({ codex, home, catalogue, cwd, model: run.model, thinking: run.thinking, tools: manifest.tools, provider, signal: controller.signal, call: async (name, args) => {
          const began = Date.now(), measurement = { name, roundTripMs: 0, outcome: 'error' }; record.tools.push(measurement);
          try {
            const packet = await api(endpoint + '/tool', run.token, { name, arguments: args });
            if (packet.error) throw new Error('Assigned tool failed.'); measurement.outcome = packet.result.isError ? 'error' : 'success'; return packet.result;
          } finally { measurement.roundTripMs = Date.now() - began; }
        } });
        const packet = await api(endpoint + '/tool', run.token, { name: 'eddy_session_status', arguments: {} });
        const status = JSON.parse(packet.result.content.find(item => item.type === 'text').text).status;
        if (status !== 'completed') throw new Error('Agent finished without completing its output.');
        record.status = 'completed'; log(`Completed ${run.id}`);
      } catch (error) {
        record.status = controller.signal.aborted ? 'cancelled' : 'failed';
        record.error = String(error.message ?? error).split(run.token).join('[redacted]').split(ticket.token).join('[redacted]').slice(0, 1000);
        if (started) {
          // Best effort after cancellation; grants may already have been revoked by the UI.
          const safeError = String(error.message ?? error).split(run.token).join('[redacted]').split(ticket.token).join('[redacted]').slice(0, 1000);
          await fetch(endpoint + '/error', { method: 'POST', headers: { Authorization: `Bearer ${run.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ error: safeError }), redirect: 'error', signal: AbortSignal.timeout(10_000) }).catch(() => {});
        }
        throw new Error(`Run ${run.id} failed: ${record.error}`);
      } finally { record.endedAt = new Date().toISOString(); record.wallClockMs = Date.now() - began; }
    }));
    const failed = result.filter(entry => entry.status === 'rejected');
    for (const entry of failed) log(entry.reason.message);
    log(`Batch finished: ${9 - failed.length} successful or previously terminal, ${failed.length} failed. Results remain in Eddy.`);
    return { inference: provider ? 'synthetic' : 'authenticated', runtime: snapshot.version, catalogueHash: snapshot.hash, qualifications: Object.fromEntries(qualified), failed: failed.length, runs: records, usage: null, cost: null };
  } finally { clearInterval(monitor); signal?.removeEventListener('abort', abort); await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const controller = new AbortController(); process.once('SIGINT', () => controller.abort()); process.once('SIGTERM', () => controller.abort());
  try {
    if (process.argv.includes('--login')) {
      const home = profile(); await mkdir(home, { recursive: true });
      if ((await readFile(path.join(home, 'config.toml'), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; })).trim()) throw new Error('Use an empty dedicated comparison profile.');
      const workspace = await mkdtemp(path.join(os.tmpdir(), 'eddy-comparison-login-'));
      try {
        const child = spawn(await executable(), ['login'], { cwd: workspace, env: environment(home), windowsHide: true, stdio: 'inherit' });
        process.exitCode = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', code => resolve(code ?? 1)); });
      } finally { await rm(workspace, { recursive: true, force: true }); }
    } else {
      const result = await runComparison(JSON.parse(await readTicket()), { signal: controller.signal });
      if (result.failed) process.exitCode = 1;
    }
  } catch (error) { console.error(error.message ?? 'Comparison runner failed.'); process.exitCode = 1; }
}
