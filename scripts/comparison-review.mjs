import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { openBrowser } from '@remotion/renderer';
import { digest } from './comparison-runtime.mjs';
import { reviewPlan } from './comparison-review-plan.mjs';

const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const json = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + '\n');
async function wait(page, expression, signal) {
  const until = Date.now() + 30_000;
  while (!await page.evaluate(expression)) { signal?.throwIfAborted(); if (Date.now() > until) throw new Error('Retained preview did not become ready.'); await new Promise(resolve => setTimeout(resolve, 100)); }
}

export async function comparisonReview({ campaign, output, origin, slots, windows, signal, log = console.log }) {
  campaign = path.resolve(campaign); output = path.resolve(output ?? path.join(campaign, 'visual-review'));
  const batch = await readJson(path.join(campaign, 'batch.json'));
  await mkdir(output); // Review generations are append-only evidence, never overwritten.
  const selected = batch.runs.filter(run => !slots || slots.includes(run.slot + 1));
  const manifest = { schema: 1, method: 'exact-frame-preview-v1', hashAlgorithm: 'SHA-256 of raw file bytes', createdAt: new Date().toISOString(), application: { build: batch.application.build, contractHash: batch.application.contractHash, sdkHash: batch.application.sdkHash }, expectedResults: selected.length,
    renderSurface: 'Retained production editor Player preview at native document dimensions',
    renderSurface: 'Retained production editor Player preview at native document dimensions',
    batchId: batch.id, reviewerSha256: digest(await readFile(new URL(import.meta.url))), runs: [], error: null,
    rubric: ['Brief adherence', 'Hierarchy, legibility and frame containment', 'Entrance, progression and exit', 'Reading/hold time and ending', 'Distinctiveness and intentionality'],
    judgmentPolicy: 'Review blind before consulting model settings. Cite result/frame windows and native images. Separate observed faults, subjective preference and uncertainty. No aggregate aesthetic score. Missing/cancelled outputs remain visible. Sound and real-time playback smoothness need separate inspection.' };
  let site, browser, failure;
  try {
    signal?.throwIfAborted();
    signal?.throwIfAborted();
    if (!origin) { site = await (await import('./comparison-headless.mjs')).openComparisonSite(campaign); origin = site.origin; }
    const url = new URL(origin);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/' || url.search || url.hash || url.username || url.password) throw new Error('Use the retained campaign’s loopback origin.');
    const api = async route => { const response = await fetch(origin + route); if (!response.ok) throw new Error(`Retained review request failed (${response.status}).`); return response.json(); };
    const identity = await api('/benchmark-build.json');
    if (identity.clientBuildId !== batch.application.build.clientBuildId) throw new Error('Review server does not match this campaign’s application build.');
    browser = await openBrowser('chrome', { logLevel: 'error', chromiumOptions: { headless: true } });
    const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
    await page.evaluateOnNewDocument('window.siteTools={};document.modelContext={registerTool:t=>window.siteTools[t.name]=t,unregisterTool:n=>delete window.siteTools[n]};');
    manifest.browser = (await page._client().send('Browser.getVersion')).value;
    for (const run of selected) {
      signal?.throwIfAborted();
      const name = `result-${String(run.slot + 1).padStart(2, '0')}`;
      const record = { result: name, runId: run.id, status: run.status, generationError: run.error, reviewStatus: 'not-reviewed', sheets: [], captures: [] };
      manifest.runs.push(record);
      if (run.status !== 'completed') continue;
      try {
        const exported = await readJson(path.join(campaign, `run-${run.id}.json`)), build = exported.finalBuild, document = exported.finalDocument;
        if (!build || build.id !== run.build_id || !document) throw new Error('Completed result has no matching retained final build.');
        const plan = reviewPlan(document, windows), directory = path.join(output, name);
        await mkdir(directory); await mkdir(path.join(directory, 'frames'));
        await json(path.join(directory, 'plan.json'), plan);
        await json(path.join(directory, 'brief.json'), { request: exported.request, context: exported.projectContext });
        record.retainedExportSha256 = digest(await readFile(path.join(campaign, `run-${run.id}.json`)));
        record.buildId = build.id; record.documentHash = build.documentHash; record.sourceHash = build.sourceHash; record.plannedCoverage = plan.coverage;
        await page.setViewport({ width: Math.max(1920, document.width + 1200), height: Math.max(1200, document.height + 1100), deviceScaleFactor: 1 });
        await page.goto({ url: `${origin}/?project=${run.project_id}&inspect=${run.session_id}`, timeout: 30_000 });
        await wait(page, '!!window.siteTools.eddy_preview_frame && [...document.querySelectorAll(".sites-composition button")].some(b=>b.textContent==="Refresh"&&!b.disabled)', signal);
        const before = await api(`/api/composition/sessions/${run.session_id}`);
        if (before.status !== 'completed' || before.buildId !== build.id || before.leaseUntil !== 0) throw new Error('Only the immutable completed result can be reviewed.');
        // Pin only the preview viewport for native-size pixels; document and renderer stay unchanged.
        await page.evaluate(`(() => { const style=document.createElement('style');style.textContent=${JSON.stringify(`.stage-viewport .preview-aspect{position:fixed!important;left:32px!important;top:32px!important;width:${document.width}px!important;height:${document.height}px!important;max-width:none!important;max-height:none!important;border:0!important;padding:0!important;box-shadow:none!important;z-index:2147483647!important}`)};document.head.append(style); })()`);
        for (const frame of plan.frames) {
          signal?.throwIfAborted();
          const receipt = await page.evaluate(`window.siteTools.eddy_preview_frame.execute({frame:${frame}})`);
          if (receipt.frame !== frame || receipt.buildId !== build.id || receipt.documentHash !== build.documentHash || receipt.sourceRevision !== build.sourceRevision) throw new Error('Frame receipt does not match the requested immutable build.');
          const rect = await page.evaluate('document.querySelector(".stage-viewport .preview-aspect").getBoundingClientRect().toJSON()');
          if (Math.abs(rect.width - document.width) > 0.01 || Math.abs(rect.height - document.height) > 0.01) throw new Error('Preview did not reach native dimensions.');
          const shot = await page._client().send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 } });
          const bytes = Buffer.from(shot.value.data, 'base64'), file = `frames/f${String(frame).padStart(6, '0')}.png`;
          await writeFile(path.join(directory, file), bytes);
          record.captures.push({ frame, seconds: frame / document.fps, file, sha256: digest(bytes), receipt, dimensions: { width: document.width, height: document.height } });
        }
        const after = await api(`/api/composition/sessions/${run.session_id}`);
        if (before.version !== after.version || before.sourceRevision !== after.sourceRevision || before.buildId !== after.buildId || after.leaseUntil !== 0) throw new Error('Review changed the authoring state.');
        record.unchangedCaptureRuns = [];
        for (const capture of record.captures) {
          const previous = record.unchangedCaptureRuns.at(-1);
          if (previous?.sha256 === capture.sha256 && previous.to === capture.frame) previous.to++;
          else record.unchangedCaptureRuns.push({ from: capture.frame, to: capture.frame + 1, sha256: capture.sha256 });
        }
        record.unchangedCaptureRuns = record.unchangedCaptureRuns.filter(window => window.to - window.from > 1).map(window => ({ ...window, seconds: (window.to - window.from) / document.fps }));
        for (const sequence of plan.sequences) for (let offset = 0; offset < sequence.frames.length; offset += 12) {
          const frames = sequence.frames.slice(offset, offset + 12), sheetFile = `${sequence.name}-${String(offset / 12 + 1).padStart(2, '0')}.png`;
          const tiles = await Promise.all(frames.map(async frame => ({ frame, image: 'data:image/png;base64,' + (await readFile(path.join(directory, record.captures.find(capture => capture.frame === frame).file))).toString('base64') })));
          const encoded = await page.evaluate(`(async () => {
            const tiles=${JSON.stringify(tiles)}, cellWidth=320, imageHeight=Math.round(cellWidth*${document.height}/${document.width}), rowHeight=imageHeight+28;
            const canvas=document.createElement('canvas');canvas.width=1280;canvas.height=88+Math.ceil(tiles.length/4)*rowHeight;
            const c=canvas.getContext('2d');c.fillStyle='#172127';c.fillRect(0,0,canvas.width,canvas.height);c.fillStyle='#eef5f7';c.font='18px sans-serif';
            c.fillText(${JSON.stringify(`${name} · ${sequence.name}`)},12,25);c.font='13px sans-serif';c.fillText(${JSON.stringify(sequence.cadence)},12,49);c.fillText('Read left → right, then next row. Native PNGs retained. Frame numbers are zero-based.',12,73);
            for(let i=0;i<tiles.length;i++){const tile=tiles[i],image=new Image();image.src=tile.image;await image.decode();const x=(i%4)*cellWidth,y=88+Math.floor(i/4)*rowHeight;c.drawImage(image,x,y,cellWidth,imageHeight);c.fillStyle='#eef5f7';c.font='14px monospace';c.fillText('f'+tile.frame+'  '+(tile.frame/${document.fps}).toFixed(3)+'s',x+8,y+imageHeight+19);}
            return canvas.toDataURL('image/png').split(',')[1];
          })()`);
          const bytes = Buffer.from(encoded, 'base64'); await writeFile(path.join(directory, sheetFile), bytes);
          record.sheets.push({ file: sheetFile, sequence: sequence.name, cadence: sequence.cadence, frames, sha256: digest(bytes) });
        }
        record.reviewStatus = 'captured'; log(`${name}: ${plan.frames.length}/${document.duration} native frames; ${record.sheets.length} labelled sheets.`);
      } catch (error) { record.reviewStatus = 'failed'; record.reviewError = error.message; }
      finally { if (record.plannedCoverage) record.coverage = { capturedFrames: record.captures.length, totalFrames: record.plannedCoverage.totalFrames, complete: record.captures.length === record.plannedCoverage.totalFrames, unsampledFrames: record.plannedCoverage.totalFrames - record.captures.length }; }
    }
  } catch (error) { failure = error; manifest.error = error.message; }
  finally { await json(path.join(output, 'manifest.json'), manifest); try { await browser?.close({ silent: true }); } finally { await site?.close(); } }
  if (failure) throw failure;
  if (manifest.runs.some(run => run.reviewStatus === 'failed')) throw new Error('Some review captures failed; inspect manifest.json.');
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const controller = new AbortController(); process.once('SIGINT', () => controller.abort()); process.once('SIGTERM', () => controller.abort());
  try {
    const { values } = parseArgs({ options: { campaign: { type: 'string' }, output: { type: 'string' }, origin: { type: 'string' }, run: { type: 'string', multiple: true }, window: { type: 'string', multiple: true }, help: { type: 'boolean' } } });
    if (values.help) console.log('node scripts/comparison-review.mjs --campaign <retained-directory> [--output <new-directory>] [--origin http://127.0.0.1:port] [--run 1] [--window 0:30]\nWindows use [from,to) frames; repeat --run/--window as needed.');
    else {
      if (!values.campaign) throw new Error('Supply --campaign; use --help for usage.');
      const slots = values.run?.map(Number); if (slots?.some(slot => !Number.isInteger(slot) || slot < 1 || slot > 9)) throw new Error('Result slots are 1–9.');
      const windows = values.window?.map(value => { if (!/^\d+:\d+$/.test(value)) throw new Error('Use --window from:to with integer frames.'); const [from, to] = value.split(':').map(Number); return { from, to }; });
      await comparisonReview({ campaign: values.campaign, output: values.output, origin: values.origin, slots, windows, signal: controller.signal });
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
