import { sessionApi } from './sessionClient';

export type ExecutorState = 'waiting for browser' | 'ready' | 'working' | 'connection lost' | 'authentication required' | 'writer conflict' | 'build/render failure';
type Assignment = { id: string; attempt: string; executorId: string; leaseUntil: number; deadlineAt: number; kind: 'build' | 'inspect' | 'analyze'; payload: any };
const interval = 10_000;

export function startExecutor(sessionId: string, options: {
  capabilities: () => Promise<('build' | 'inspect' | 'analyze')[]>;
  execute: (operation: Assignment, signal: AbortSignal) => Promise<unknown>;
  changed: () => Promise<unknown>;
  state: (state: ExecutorState) => void;
  available: () => boolean;
  backgroundAvailable?: () => boolean;
}) {
  const storageKey = `eddy.executor.${sessionId}`;
  let saved: { executorId: string; id?: string; attempt?: string };
  try { saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') ?? { executorId: crypto.randomUUID() }; }
  catch { saved = { executorId: crypto.randomUUID() }; }
  const remember = () => { try { sessionStorage.setItem(storageKey, JSON.stringify(saved)); } catch { /* Reload can safely reassign after expiry. */ } };
  remember();
  let stopped = false, observing = false, executing = false, lost = false, failures = 0;
  let controller: AbortController | undefined;
  let assignment: Assignment | undefined, completed: unknown, version: string | null | undefined;
  let capabilities: ('build' | 'inspect' | 'analyze')[] | undefined;
  const ignored = new Set<string>();
  const state = (value: ExecutorState) => { if (!stopped) options.state(value); };
  const mayObserve = () => document.visibilityState === 'visible' || (globalThis as any).__eddyBackground === true || options.backgroundAvailable?.() === true;
  const request = <T,>(id: string, data: unknown) => sessionApi<T>(`sessions/${sessionId}/operation/${id}`, data);
  const forget = () => { controller?.abort(); assignment = undefined; completed = undefined; saved = { executorId: saved.executorId }; remember(); };
  const fault = (error: unknown) => {
    lost = true; failures++;
    const status = (error as { status?: number }).status;
    state(status === 401 || status === 403 ? 'authentication required' : status === 409 || status === 423 || status === 404 ? 'writer conflict' : 'connection lost');
    if (status === 401 || status === 403 || status === 404) failures = 3;
  };
  const finish = async () => {
    if (!assignment || completed === undefined || stopped || lost) return;
    const value = assignment;
    try {
      const receipt = await request<{ status: string }>(value.id, { ...completed as object, executorId: saved.executorId, attempt: value.attempt });
      if (stopped) return;
      const failed = receipt.status === 'failed';
      forget(); await options.changed(); state(failed ? 'build/render failure' : 'ready');
    } catch (error) { fault(error); } // Keep identity until authoritative reconciliation resolves the acknowledgement.
  };
  const execute = (value: Assignment) => {
    value.executorId = saved.executorId;
    assignment = value; completed = undefined; saved.id = value.id; saved.attempt = value.attempt; remember();
    controller = new AbortController();
    const activeController = controller;
    const deadline = setTimeout(() => activeController.abort(), Math.max(0, value.deadlineAt - Date.now()));
    executing = true; state('working');
    void options.execute(value, activeController.signal).catch(error => ({ error: error instanceof Error ? error.message : String(error) }))
      .then(async result => {
        clearTimeout(deadline); executing = false;
        if (assignment === value) { completed = result; await finish(); }
      });
  };
  const tick = async () => {
    if (stopped || observing || failures >= 3 || (!saved.id && !mayObserve())) return;
    observing = true;
    try {
      // Reconnect/reload always reads the outcome before renewing, resuming or requesting another assignment.
      if (saved.id) {
        let current = await request<any>(saved.id, { action: lost || !assignment ? 'resume' : 'renew', executorId: saved.executorId, attempt: saved.attempt });
        if (stopped) return;
        if (current.payload && !executing && completed === undefined && !capabilities) {
          try { capabilities = await options.capabilities(); }
          catch { state('build/render failure'); return; }
          if (stopped) return;
          // Loading can outlive the assignment. Reconcile again before starting it.
          current = await request<any>(saved.id, { action: 'resume', executorId: saved.executorId, attempt: saved.attempt });
          if (stopped) return;
        }
        lost = false; failures = 0;
        if (['done', 'failed', 'interrupted', 'connection lost', 'waiting for browser'].includes(current.status)) {
          if (['done', 'failed', 'interrupted'].includes(current.status)) ignored.add(saved.id); forget(); await options.changed();
          state(current.status === 'done' ? capabilities ? 'ready' : 'waiting for browser' : current.status === 'failed' ? 'build/render failure' : 'connection lost');
        } else if (current.payload && !executing && completed === undefined) {
          if (!capabilities?.includes(current.kind)) throw new Error('Executor capability unavailable.');
          execute(current);
        }
        else if (current.status === 'working') { if (current.leaseUntil && assignment) assignment.leaseUntil = current.leaseUntil; await finish(); }
        return;
      }
      if (executing || !options.available()) return;
      const observation = await sessionApi<{ operations: string[]; version: string | null }>(`sessions/${sessionId}/executor`);
      if (stopped) return;
      lost = false; failures = 0;
      // The first observation reconciles work accepted while initial context was loading.
      if (observation.version !== version) { await options.changed(); version = observation.version; }
      if (observation.operations.some(id => !ignored.has(id)) && !capabilities) {
        state('waiting for browser');
        try { capabilities = await options.capabilities(); }
        catch { state('build/render failure'); return; } // No claim yet; retry on the existing observation interval.
      }
      if (stopped || lost || !mayObserve() || !options.available()) return;
      state(capabilities ? 'ready' : 'waiting for browser');
      for (const id of observation.operations) {
        if (stopped || !mayObserve() || !options.available()) return;
        if (ignored.has(id)) continue;
        const current = await request<any>(id, { action: 'claim', executorId: saved.executorId, capabilities, available: true });
        if (stopped) return;
        if (current.payload) { execute(current); break; }
        if (['done', 'failed', 'interrupted'].includes(current.status)) ignored.add(id);
      }
    } catch (error) { fault(error); }
    finally { observing = false; }
  };
  const wake = () => { failures = 0; if (mayObserve()) void tick(); else if (!saved.id) state('connection lost'); };
  const offline = () => { lost = true; state('connection lost'); };
  const timer = setInterval(() => { if (assignment && assignment.leaseUntil <= Date.now()) { lost = true; controller?.abort(); state('connection lost'); } void tick(); }, interval);
  document.addEventListener('visibilitychange', wake); window.addEventListener('online', wake); window.addEventListener('eddy-wake', wake); window.addEventListener('offline', offline);
  void tick();
  return () => { stopped = true; controller?.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', wake); window.removeEventListener('online', wake); window.removeEventListener('eddy-wake', wake); window.removeEventListener('offline', offline); };
}
