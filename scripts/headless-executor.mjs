import { openBrowser } from '@remotion/renderer';

// Keeps a headless editor tab open for every project with an active agent run, so MCP builds,
// frame previews and text-layout reads work without a visible browser tab.
// The tab is an ordinary executor: it claims operations through the same fenced lifecycle as a person's tab.
export function startHeadlessExecutor({ origin, pollMs = 3_000, lingerMs = 10 * 60_000, log = console.log }) {
  const pages = new Map(); // projectId -> { page, lastActive }
  let browser, launching, stopped = false, polling = false;

  const activeProjects = async () => {
    const active = new Set();
    let cursor = null;
    do {
      const response = await fetch(`${origin}/api/projects${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, { cache: 'no-store' });
      if (!response.ok) throw new Error(`Project list returned ${response.status}.`);
      const page = await response.json();
      for (const project of page.items) if (project.active_session_id) active.add(project.id);
      cursor = page.nextCursor;
    } while (cursor);
    return active;
  };

  const ensureBrowser = () => browser ? Promise.resolve(browser) : launching ??= openBrowser('chrome', { logLevel: 'error', chromiumOptions: { headless: true } })
    .then(value => { browser = value; launching = undefined; return value; }, error => { launching = undefined; throw error; });

  const open = async projectId => {
    const instance = await ensureBrowser();
    const page = await instance.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
    await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
    await page.goto({ url: `${origin}/?project=${encodeURIComponent(projectId)}`, timeout: 30_000 });
    pages.set(projectId, { page, lastActive: Date.now() });
    log(`Headless executor: opened project ${projectId}`);
  };

  const close = async projectId => {
    const entry = pages.get(projectId); pages.delete(projectId);
    await entry?.page.close().catch(() => {});
    log(`Headless executor: closed project ${projectId}`);
    if (!pages.size && browser) { const idle = browser; browser = undefined; await idle.close({ silent: true }).catch(() => {}); }
  };

  const poll = async () => {
    if (stopped || polling) return;
    polling = true;
    try {
      const active = await activeProjects(), now = Date.now();
      for (const projectId of active) {
        const entry = pages.get(projectId);
        if (entry) entry.lastActive = now;
        else await open(projectId).catch(error => log(`Headless executor: could not open ${projectId}: ${error.message}`));
      }
      // Linger after a run ends so follow-up inspections of the finished run still have an executor.
      for (const [projectId, entry] of pages) if (!active.has(projectId) && now - entry.lastActive > lingerMs) await close(projectId);
    } catch (error) { log(`Headless executor: ${error.message}`); }
    finally { polling = false; }
  };

  const timer = setInterval(() => void poll(), pollMs);
  void poll();
  return async () => {
    stopped = true; clearInterval(timer);
    for (const projectId of [...pages.keys()]) await close(projectId);
    await browser?.close({ silent: true }).catch(() => {});
  };
}
