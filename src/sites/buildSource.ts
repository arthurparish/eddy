import type { CompositionDocument } from '../editor/document';

let compiler: Promise<string> | undefined;
export async function buildSource(files: Record<string, string>): Promise<CompositionDocument> {
  compiler ??= fetch('/source-compiler.js').then(r => { if (!r.ok) throw new Error('Compiler could not be loaded.'); return r.text(); }).catch(e => { compiler = undefined; throw e; });
  const script = await compiler;
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe'); frame.hidden = true; frame.sandbox.add('allow-scripts');
    // No same-origin permission: authored code has neither cookies/storage nor access to the app.
    // The worker inherits this CSP, preventing source code from making network requests.
    frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:; connect-src 'none'"><script>
      let worker;
      addEventListener('message', e => {
        if (e.source !== parent || worker) return;
        worker = new Worker(URL.createObjectURL(new Blob([e.data.script], {type:'text/javascript'})));
        worker.onmessage = event => { parent.postMessage(event.data, '*'); worker.terminate(); };
        worker.onerror = event => parent.postMessage({error: event.message || 'Source build failed.'}, '*');
        worker.postMessage({files:e.data.files});
      });
      parent.postMessage({ready:true}, '*');
    <\/script>`;
    const cleanup = () => { clearTimeout(timer); window.removeEventListener('message', receive); frame.remove(); };
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow) return;
      if (event.data?.ready) { frame.contentWindow!.postMessage({ script, files }, '*'); return; }
      cleanup();
      if (event.data?.error) reject(new Error(String(event.data.error)));
      else if (event.data?.document) resolve(event.data.document);
      else reject(new Error('Source did not produce a document.'));
    };
    const timer = setTimeout(() => { cleanup(); reject(new Error('Build exceeded 15 seconds. Check for a loop or oversized output.')); }, 15_000);
    window.addEventListener('message', receive); document.body.appendChild(frame);
  });
}
