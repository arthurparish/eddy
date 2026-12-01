// Conversations drive this page while it is hidden, when browsers stop animation frames and slow timers to once a
// minute. A worker's timers are not slowed, so they stand in.
const run = new Map<number, () => void>(); let next = 1, worker: Worker | null | undefined;
function clock() {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(URL.createObjectURL(new Blob(['onmessage = e => { const { id, ms, every } = e.data; (every ? setInterval : setTimeout)(() => postMessage(id), ms); }'], { type: 'text/javascript' })));
    worker.onmessage = event => run.get(event.data)?.();
  } catch { worker = null; }
  return worker;
}
export function steadyInterval(action: () => void, ms: number) {
  const ticker = clock(); if (!ticker) { const timer = setInterval(action, ms); return () => clearInterval(timer); }
  const id = next++; run.set(id, action); ticker.postMessage({ id, ms, every: true }); return () => { run.delete(id); };
}
/** Keeps animation frames coming while hidden. */
export function installBackground() {
  (globalThis as any).__eddyBackground = true; // One page edits at a time, so this page may claim work while hidden.
  const native = window.requestAnimationFrame.bind(window), cancel = window.cancelAnimationFrame.bind(window), substitutes = new Map<number, () => void>();
  window.requestAnimationFrame = callback => {
    let done = false; const once = (time: number) => { if (done) return; done = true; substitutes.delete(handle); callback(time); };
    const handle = native(once);
    if (document.visibilityState === 'hidden' && clock()) {
      const id = next++; run.set(id, () => { run.delete(id); cancel(handle); once(performance.now()); });
      substitutes.set(handle, () => { done = true; run.delete(id); }); clock()!.postMessage({ id, ms: 33 });
    }
    return handle;
  };
  window.cancelAnimationFrame = handle => { substitutes.get(handle)?.(); substitutes.delete(handle); cancel(handle); };
}
