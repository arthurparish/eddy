// What a conversation needs to tell why the open page is not answering as expected.
const recent: string[] = [], executors: Record<string, string> = {};
export const note = (line: string) => { recent.push(new Date().toISOString().slice(11, 19) + ' ' + line.slice(0, 400)); if (recent.length > 60) recent.shift(); };
export const executorState = (id: string, state: string) => { if (executors[id] !== state) { executors[id] = state; note(`executor ${id.slice(0, 8)}: ${state}`); } };
export function watchPage() {
  const show = (value: unknown) => value instanceof Error ? value.message : typeof value === 'string' ? value : (() => { try { return JSON.stringify(value); } catch { return String(value); } })();
  const error = console.error.bind(console); console.error = (...args) => { note('error ' + args.map(show).join(' ')); error(...args); };
  const warn = console.warn.bind(console); console.warn = (...args) => { const line = args.map(show).join(' '); if (!/licenseKey/.test(line)) note('warn ' + line); warn(...args); };
  addEventListener('error', event => note('uncaught ' + event.message)); addEventListener('unhandledrejection', event => note('rejected ' + show(event.reason)));
  document.addEventListener('securitypolicyviolation', event => { if (!/remotion.pro/.test(event.blockedURI)) note(`blocked ${event.violatedDirective} ${event.blockedURI}`); });
}
export const diagnostics = () => ({ release: __EDDY_RELEASE__, build: __EDDY_BUILD__, visibility: document.visibilityState, focused: document.hasFocus(), path: location.pathname, executors, recent });
