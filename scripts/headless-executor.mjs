import { openBrowser } from '@remotion/renderer';

// Keeps a headless editor tab open for every project with an active agent run (and every comparison batch
// with a run in progress), so MCP builds, frame previews and text-layout reads work without a visible tab.
// The tab is an ordinary executor: it claims operations through the same fenced lifecycle as a person's tab.
export function startHeadlessExecutor({ origin, pollMs = 3_000, lingerMs = 10 * 60_000, log = console.log }) {
  const pages = new Map(); // editor route -> { page, lastActive }
  let browser, launching, stopped = false, polling = false;

  const read = async route => {
    const response = await fetch(origin + route, { cache: 'no-store' });
    if (!response.ok) throw new Error(`${route} returned ${response.status}.`);
    return response.json();
  };
  // Targets are editor URLs: a project with an active run, or a comparison batch with an agent mid-run
  // (comparison runs build in their batch page's executors).
  const activeTargets = async () => {
    const active = new Set();
    let cursor = null;
    do {
      const page = await read(`/api/projects${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
      for (const project of page.items) if (project.active_session_id) active.add(`/?project=${encodeURIComponent(project.id)}`);
      cursor = page.nextCursor;
    } while (cursor);
    for (const batch of await read('/api/comparisons')) {
      if (batch.state !== 'ready') continue;
      const detail = await read(`/api/comparisons/${encodeURIComponent(batch.id)}`);
      if (detail.runs.some(run => run.status === 'active' && !run.error)) active.add(`/?comparisons=${encodeURIComponent(batch.id)}`);
    }
    return active;
  };

  const ensureBrowser = () => browser ? Promise.resolve(browser) : launching ??= openBrowser('chrome', { logLevel: 'error', chromiumOptions: { headless: true } })
    .then(value => { browser = value; launching = undefined; return value; }, error => { launching = undefined; throw error; });

  const open = async target => {
    const instance = await ensureBrowser();
    const page = await instance.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
    await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
    await page.goto({ url: origin + target, timeout: 30_000 });
    pages.set(target, { page, lastActive: Date.now() });
    log(`Headless executor: opened ${target}`);
  };

  const close = async target => {
    const entry = pages.get(target); pages.delete(target);
    await entry?.page.close().catch(() => {});
    log(`Headless executor: closed ${target}`);
    if (!pages.size && browser) { const idle = browser; browser = undefined; await idle.close({ silent: true }).catch(() => {}); }
  };

  const poll = async () => {
    if (stopped || polling) return;
    polling = true;
    try {
      const active = await activeTargets(), now = Date.now();
      for (const target of active) {
        const entry = pages.get(target);
        if (entry) entry.lastActive = now;
        else await open(target).catch(error => log(`Headless executor: could not open ${target}: ${error.message}`));
      }
      // Linger after a run ends so follow-up inspections of the finished run still have an executor.
      for (const [target, entry] of pages) if (!active.has(target) && now - entry.lastActive > lingerMs) await close(target);
    } catch (error) { log(`Headless executor: ${error.message}`); }
    finally { polling = false; }
  };

  const timer = setInterval(() => void poll(), pollMs);
  void poll();
  return async () => {
    stopped = true; clearInterval(timer);
    for (const target of [...pages.keys()]) await close(target);
    await browser?.close({ silent: true }).catch(() => {});
  };
}
