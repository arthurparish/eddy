// Adapts what the artifact frame cannot do: query-string navigation, root-relative API and media URLs, native
// dialogs, and anchor downloads.
import { setConfirmAction } from '../../src/shared/confirmAction';

export type Nav = { search: string; origin: string; href: string; previewSearch: string; replaceState(state: unknown, title: string, url: string): void; open(url: string): unknown; go(url: string): void };
let remount = () => {};
export const onNavigate = (handler: () => void) => { remount = handler; };
const nav: Nav = {
  search: '', origin: location.origin, get href() { return location.origin + '/' + nav.search; }, previewSearch: '',
  replaceState(_state, _title, url) { nav.search = new URL(url, location.origin).search; },
  open: () => null,
  go(url) { nav.search = new URL(url, location.origin).search; remount(); },
} as Nav;
(globalThis as any).__eddyNav = nav;
// The editor hides what only works as a standalone page (a separate preview window).
(globalThis as any).__eddyArtifact = true;
export { nav };

export function ask(question: string, options: string[]): Promise<string> {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog'); dialog.className = 'eddy-ask';
    const text = document.createElement('p'); text.textContent = question;
    const row = document.createElement('div');
    const done = (value: string) => { dialog.close(); dialog.remove(); resolve(value); };
    options.forEach((label, index) => { const button = document.createElement('button'); button.textContent = label; if (index === options.length - 1) button.className = 'sites-primary'; button.onclick = () => done(label); row.append(button); });
    dialog.addEventListener('cancel', event => { event.preventDefault(); done(options[0]); });
    dialog.append(text, row); document.body.append(dialog); dialog.showModal();
  });
}
export function toast(message: string, tone: 'info' | 'error' = 'info') {
  const item = document.createElement('div'); item.className = `eddy-toast is-${tone}`; item.setAttribute('role', tone === 'error' ? 'alert' : 'status'); item.textContent = message;
  document.body.append(item); setTimeout(() => item.remove(), tone === 'error' ? 9000 : 4500);
}

type Downloads = { save(request: { filename: string; data: Blob }): Promise<{ status: string }> };
export async function offerFile(downloads: Downloads | null, filename: string, data: Blob) {
  if (!downloads) { toast('This view cannot save files. Open Eddy on claude.ai to download.', 'error'); return; }
  try { await downloads.save({ filename, data }); }
  catch (error: any) { if (error?.code !== 'declined') toast(`Could not save ${filename}: ${error?.message ?? error?.code ?? error}`, 'error'); }
}

const asset = /^(?:https?:\/\/[^/]+)?\/api\/projects\/([^/]+)\/assets\/([^/?#]+)$/;
export function installHost(options: { downloads: Downloads | null; media: (key: string) => Blob | null; api: (url: string, init: RequestInit) => Promise<Response> }) {
  setConfirmAction(async message => await ask(message, ['Cancel', 'Continue']) === 'Continue');

  const nativeFetch = globalThis.fetch.bind(globalThis), compiler = new URL('source-compiler.txt', document.baseURI).href;
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const request = input instanceof Request ? input : null, url = new URL(request?.url ?? String(input), location.origin);
    if (url.origin === location.origin && url.pathname.startsWith('/api/')) {
      const headers = new Headers(init.headers ?? request?.headers), method = (init.method ?? request?.method ?? 'GET').toUpperCase();
      if (!['GET', 'HEAD'].includes(method) && url.pathname !== '/api/mcp') headers.set('origin', location.origin);
      const signal = init.signal ?? request?.signal ?? undefined; signal?.throwIfAborted();
      const answer = options.api(url.href, { method, headers, body: init.body ?? (request && !['GET', 'HEAD'].includes(method) ? await request.clone().blob() : undefined), signal });
      if (!signal) return answer;
      return Promise.race([answer, new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))]);
    }
    if (url.origin === location.origin && url.pathname === '/source-compiler.js') return nativeFetch(compiler, init);
    return nativeFetch(input as any, init);
  }) as typeof fetch;

  // Elements cannot load /api/ URLs here (no service worker), so project media is served from memory.
  const urls = new Map<string, string>();
  const resolve = (value: string) => {
    const match = asset.exec(value); if (!match) return value;
    const key = `${decodeURIComponent(match[1])}/${decodeURIComponent(match[2])}`;
    if (!urls.has(key)) { const blob = options.media(key); if (!blob) return value; urls.set(key, URL.createObjectURL(blob)); }
    return urls.get(key)!;
  };
  (globalThis as any).__eddyAssetUrl = resolve;
  for (const type of [HTMLImageElement, HTMLMediaElement, HTMLSourceElement]) {
    const descriptor = Object.getOwnPropertyDescriptor(type.prototype, 'src')!;
    Object.defineProperty(type.prototype, 'src', { ...descriptor, set(value) { descriptor.set!.call(this, resolve(String(value))); } });
  }
  const setAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name: string, value: string) {
    const mapped = name === 'src' && (this instanceof HTMLImageElement || this instanceof HTMLMediaElement || this instanceof HTMLSourceElement) ? resolve(String(value)) : value;
    return setAttribute.call(this, name, mapped);
  };
  const cssUrl = /url\(\s*(["']?)((?:https?:\/\/[^/"')]+)?\/api\/projects\/[^"')]+)\1\s*\)/g;
  const css = (value: unknown) => typeof value === 'string' && value.includes('/api/projects/') ? value.replace(cssUrl, (_w, _q, src) => `url("${resolve(src)}")`) : value;
  const setProperty = CSSStyleDeclaration.prototype.setProperty;
  CSSStyleDeclaration.prototype.setProperty = function (name, value, priority) { return setProperty.call(this, name, css(value) as string, priority); };
  (globalThis as any).__eddyCss = css;

  const save = async (anchor: HTMLAnchorElement) => {
    const name = anchor.download || 'eddy-download', href = anchor.href, blob = await (await fetch(href)).blob();
    await offerFile(options.downloads, name, blob);
  };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) { void save(this); return; } click.call(this); };
  document.addEventListener('click', event => {
    const anchor = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null; if (!anchor) return;
    const href = anchor.getAttribute('href')!;
    if (anchor.hasAttribute('download') || asset.test(href)) { event.preventDefault(); if (!anchor.hasAttribute('download')) anchor.download = anchor.title || 'media'; void save(anchor); }
    else if (href.startsWith('/')) { event.preventDefault(); nav.go(href); }
  }, true);
}
