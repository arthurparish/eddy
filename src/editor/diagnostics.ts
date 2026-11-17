type DiagnosticState = {
  startedAt: number;
  counters: Record<string, number>;
  gauges: Record<string, number>;
};

declare global {
  interface Window {
    __glenndDiagnostics?: DiagnosticState;
  }
}

const enabled = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('diagnostics');

const readState = () => {
  const state = window.__glenndDiagnostics;
  if (!state) return { startedAt: performance.now(), counters: {}, gauges: {} };
  state.gauges ??= {};
  return state;
};

const publishState = (state: DiagnosticState) => {
  window.__glenndDiagnostics = state;
  document.documentElement.setAttribute('data-glennd-diagnostics', JSON.stringify(state));
};

export const diagnosticsEnabled = enabled;

export const markDiagnostic = (name: string, amount = 1) => {
  if (!enabled) return;
  const state = readState();
  state.counters[name] = (state.counters[name] ?? 0) + amount;
  publishState(state);
};

export const setDiagnosticGauge = (name: string, value: number) => {
  if (!enabled) return;
  const state = readState();
  state.gauges[name] = value;
  publishState(state);
};

export const readDiagnosticCounters = () => ({ ...(enabled ? readState().counters : {}) });
