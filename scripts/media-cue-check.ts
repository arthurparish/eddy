import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { build } from 'esbuild';
import { openBrowser } from '@remotion/renderer';
import { analysisParameters, audioCues, selectCues, mapMediaCue, mediaAnalysisVersion, mediaAnalysisDescription, mediaAnalysisProperties } from '../src/shared/mediaCues';
import { makeBase } from '../src/editor/document';
import { syntheticDocument } from '../tests/synthetic';
import { mediaCueFixtures } from './media-cue-fixtures';

const output = path.resolve(process.argv.find(a => a.startsWith('--output='))?.slice(9) ?? '../output/brief-19-media-cue-sync');
await mkdir(output, { recursive: true });
const fixtures = await mediaCueFixtures(path.join(output, 'fixtures'));
const write = async (name: string, value: unknown) => { await mkdir(path.dirname(path.join(output, name)), { recursive: true }); await writeFile(path.join(output, name), JSON.stringify(value, null, 2) + '\n'); };
const parameters = analysisParameters({});
await write('analyzer-contract.json', { version: mediaAnalysisVersion, operation: 'eddy_analyze_media', description: mediaAnalysisDescription, input: mediaAnalysisProperties, defaults: parameters, output: { media: 'duration, dimensions, estimated frame rate/timing base, audio presence and stream codecs/first timestamps', cues: ['type','timeSeconds','sourceTimeSeconds','frame','strength','confidence','metadata'], counts: 'detected, eligible, returned, belowSensitivity and omittedByLimit', provenance: 'asset R2 identity, SHA-256, version, requested parameters, actual analyzed range and decoder version' }, mutation: 'none', mappingOperation: 'eddy_map_media_cues', timing: 'round(sourceSeconds*composition.fps)-sourceStartFrame+inFrame; original timestamp and exact seconds retained separately; active range/parent gates reported', density: 'Strength-ranked round robin across cue types, then chronological output; all includes every detected strength until the explicit reported candidate limit', bounds: { rangeSeconds: 120, sourceBytes: 100_000_000, candidates: 256, summaries: 4, summaryBytes: 512_000, coarseHz: 8, samplePixels: [64,36], refinementIntervals: 64 }, floors: { audioRms: .0001, silenceRms: '.001 or 1.5% of peak', visualPeakDifference: .002 }, limitations: ['signal/event evidence only','muted Eddy playback/export','short events between coarse samples may be missed','motion/flashes may resemble cuts','codec support follows browser WebCodecs'] });
assert.deepEqual(audioCues(Array(100).fill(0), 0), []);
assert.deepEqual(audioCues(Array(100).fill(.4), 0), [], 'Constant energy has no invented beat');
const irregular = Array(600).fill(0); for (const i of [50, 113, 280, 335]) irregular[i] = .5;
assert.equal(audioCues(irregular, 0).filter(c => c.type === 'beat').length, 0);
assert.throws(() => analysisParameters({ endSeconds: 121 }), /Invalid/);
assert.throws(() => analysisParameters({ sensitivity: 'bogus' }), /Invalid/);
assert.throws(() => analysisParameters({ families: ['audio', 'audio'] }), /Invalid/);
const dense = audioCues(irregular, 0), truncated = selectCues(dense, analysisParameters({ sensitivity: 'all', maxCandidates: 2 }));
assert.equal(truncated.cues.length, 2); assert.ok(truncated.counts.omittedByLimit > 0);
assert.ok(truncated.cues.some(c => c.type === 'audio-onset'), 'Dense silence boundaries cannot starve all onset candidates');
assert.equal(selectCues([{...dense[0],type:'audio-onset',strength:.1},{...dense[0],type:'scene-cut',strength:.9}],analysisParameters({maxCandidates:1})).cues[0].type,'scene-cut','A one-cue limit prefers stronger evidence');
const mappingResults = [];
for (const fps of [24, 25, 30, 60]) {
  const doc = { ...syntheticDocument('mapping'), fps, duration: 10 * fps, elements: [{ id: 'v', name: 'Video', kind: 'video' as const, parentId: null, visible: true, locked: false, inFrame: fps, outFrame: 5 * fps, base: makeBase(), tracks: [], videoAppearance: { src: '/source.mp4', fit: 'cover' as const, radius: 0, sourceStartFrame: 2 * fps } }] };
  const forward = mapMediaCue(doc, 'v', 3.14), trimmed = mapMediaCue(doc, 'v', 1), boundary = mapMediaCue(doc, 'v', 6);
  assert.equal(forward.compositionFrame, Math.round(3.14 * fps) - fps); assert.ok(forward.active);
  assert.equal(trimmed.active, false); assert.equal(boundary.active, false);
  doc.elements[0].videoAppearance.sourceStartFrame = 0;
  const untrimmed = mapMediaCue(doc, 'v', 0); assert.equal(untrimmed.compositionFrame, fps); assert.ok(untrimmed.active);
  mappingResults.push({ fps, forward, trimmed, boundary, untrimmed });
}
const parentDoc = syntheticDocument('parent');
parentDoc.elements = [{ id: 'g', name: 'group', kind: 'group', parentId: null, visible: true, locked: false, inFrame: 15, outFrame: 30, base: makeBase(), tracks: [] }, { id: 'v', name: 'video', kind: 'video', parentId: 'g', visible: true, locked: false, inFrame: 0, outFrame: 60, base: makeBase(), tracks: [], videoAppearance: { src: '/source.mp4', sourceStartFrame: 0, radius: 0, fit: 'cover' } }];
assert.equal(mapMediaCue(parentDoc, 'v', .2).active, false); assert.ok(mapMediaCue(parentDoc, 'v', .6).active);
assert.throws(()=>mapMediaCue(parentDoc,'v',1e308),/safe composition frame/);
await write('timing-mapping-results.json', { pass: true, cases: mappingResults, parentGate: true, rounding: 'Each source timestamp independently; no accumulated increments' });

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-media-cues-'));
let browser: any;
const bundle = path.join(root, 'analysis.js');
await build({ stdin: { contents: 'import {MediaAnalysisCache} from "./src/sites/mediaAnalysis"; import {analysisParameters} from "./src/shared/mediaCues"; globalThis.cueTest={cache:new MediaAnalysisCache(),analysisParameters};', resolveDir: process.cwd(), loader: 'ts' }, outfile: bundle, bundle: true, platform: 'browser', format: 'iife', target: 'es2022' });
let requests = 0;
const server = http.createServer(async (req, res) => {
  const name = req.url?.slice(1).split('?')[0];
  if (name === 'analysis.js') { res.setHeader('Content-Type', 'application/javascript'); res.end(await readFile(bundle)); }
  else if (name && fixtures[name]) { requests++; res.setHeader('Content-Type', 'video/mp4'); res.end(await readFile(fixtures[name])); }
  else { res.setHeader('Content-Type', 'text/html'); res.end('<script src="/analysis.js"></script>'); }
});
try {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  browser = await openBrowser('chrome', { logLevel: 'error', browserExecutable: process.env.EDDY_TEST_BROWSER ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page.goto({ url: origin, timeout: 30000 });
  const results: Record<string, any> = {};
  const analyze = async (name: string, extra: any = {}, identity = name) => page.evaluate(`cueTest.cache.analyze(${JSON.stringify({ id: name, url: '/' + name, identity, size: (await readFile(fixtures[name])).length })},cueTest.analysisParameters(${JSON.stringify(extra)}),new AbortController().signal)`);
  for (const name of Object.keys(fixtures).filter(n => n !== 'corrupt' && n !== 'unsupported')) {
    console.log('Analyse fixture ' + name);
    results[name] = await analyze(name);
    assert.equal(results[name].resources.inputDisposed, true); assert.equal(results[name].resources.retainedDecodedFrames, 0);
  }
  await write('fixture-results.json', { status: 'asserting', fixtures, results });
  for (const name of ['transients', 'quiet', 'mixed']) {
    const cues = results[name].cues.filter((c: any) => c.type === 'audio-onset');
    for (const time of [.5, 1.5, 2.5, 3.5, 4.5, 5.5]) assert.ok(cues.some((c: any) => Math.abs(c.sourceTimeSeconds - time) <= .03), `${name}: missed onset ${time}`);
    assert.ok(results[name].cues.some((c: any) => c.type === 'beat'));
  }
  assert.ok(results['no-audio'].messages.includes('NO AUDIO STREAM'));
  assert.equal(results.silence.cues.length, 0); assert.equal(results.static.cues.length, 0); assert.equal(results.short.cues.length, 0);
  for (const name of ['cuts', 'mixed']) for (const time of [1.2, 2.8, 4.2]) assert.ok(results[name].cues.some((c: any) => c.type === 'scene-cut' && Math.abs(c.sourceTimeSeconds - time) < .035), `${name}: missed cut ${time}`);
  assert.equal(results.gradual.cues.filter((c: any) => c.type === 'scene-cut').length, 0);
  assert.ok(results.gradual.cues.some((c: any) => c.type === 'visual-change-region'));
  assert.ok(results.tone.messages.includes('NO STRONG AUDIO CUES')); assert.equal(results.tone.cues.filter((c: any) => c.type === 'beat').length, 0);
  assert.ok(results.tone.cues.every((c: any) => c.confidence <= .25 && c.metadata.boundary), 'Retained startup-edge evidence is explicitly low-confidence');
  await assert.rejects(analyze('unsupported'), /unsupported codec/);
  const first = await analyze('mixed'), before = requests, repeat = await analyze('mixed');
  assert.equal(repeat.cache.hit, true); assert.equal(requests, before); assert.deepEqual(first.cues, repeat.cues);
  const originalMixed = fixtures.mixed; fixtures.mixed = fixtures.quiet;
  const changed = await analyze('mixed', {}, 'changed'); assert.equal(changed.cache.hit, false); assert.equal(requests, before + 1); assert.notEqual(changed.asset.sha256, first.asset.sha256);
  fixtures.mixed = originalMixed;
  const rebuilt = await analyze('mixed'); assert.deepEqual(rebuilt.cues,first.cues); assert.equal(rebuilt.asset.sha256,first.asset.sha256);
  const all = await analyze('mixed', { sensitivity: 'all', maxCandidates: 256 }); assert.ok(all.counts.eligible >= results.mixed.counts.eligible);
  const range = await analyze('mixed', { startSeconds: 2, endSeconds: 3 }); assert.ok(range.cues.every((c: any) => c.timeSeconds >= 2 && c.timeSeconds < 3));
  const agentMatrix = await readFile(path.join(output,'qualification-matrix.json'),'utf8').then(text=>JSON.parse(text)).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
  const parity = [];
  for (const run of agentMatrix) for (const call of run.toolCalls.filter((c:any)=>c.name==='eddy_analyze_media'&&!c.error)) {
    const name = run.id==='audio-onset-sync'?'transients':run.id==='visual-cut-sync'?'cuts':'mixed';
    const current = await analyze(name,call.result.provenance.parameters);
    assert.equal(current.asset.sha256,call.result.asset.sha256,'Qualified agent used identical source bytes');
    const timing = (cues:any[])=>cues.map(cue=>({type:cue.type,sourceTimeSeconds:cue.sourceTimeSeconds,resolutionSeconds:cue.metadata.resolutionSeconds}));
    assert.deepEqual(timing(current.cues),timing(call.result.cues),'Final analyser preserves real-agent cue types and original source timestamps');
    let maximumStrengthVariation = 0;
    for (const [index,cue] of current.cues.entries()) {
      const old = call.result.cues[index]; maximumStrengthVariation = Math.max(maximumStrengthVariation,Math.abs(cue.strength-old.strength));
      assert.ok(Math.abs(cue.strength-old.strength)<=1/255 && Math.abs(cue.confidence-old.confidence)<=1/255,'Strength/confidence stable within one 8-bit intensity step across decoder paths');
    }
    parity.push({case:run.id,assetSha256:current.asset.sha256,parameters:current.provenance.parameters,cues:current.cues.length,maximumStrengthVariation,pass:true});
  }
  await write('agent-analysis-parity.json',{pass:true,cases:parity.length,runs:parity,meaning:'Final analyser redecoded exact real-agent bytes/parameters: identical types/source timestamps, strengths/confidence within one 8-bit intensity step across standalone/Site decoder paths; rendering/document model unchanged'});
  await assert.rejects(analyze('corrupt'), /format|MP4|Invalid|No|input/i);
  await assert.rejects(page.evaluate(`(()=>{const stop=new AbortController();stop.abort();return cueTest.cache.analyze(${JSON.stringify({id:'aborted',url:'/mixed',identity:'aborted',size:(await readFile(fixtures.mixed)).length})},cueTest.analysisParameters({}),stop.signal)})()`), /abort/i);
  await page.evaluate('cueTest.cache.dispose()'); const disposed = await page.evaluate('cueTest.cache.summary()'); assert.equal(disposed.entries, 0); assert.equal(disposed.bytes, 0);
  await assert.rejects(analyze('mixed'), /disposed/);
  await write('fixture-results.json', { pass: true, fixtures, results, allSensitivity: all.counts, range, corruptRejected: true, irregularBeatRejected: true, noiseFloor: 'RMS .0001; near-silence threshold max(.001, peak*.015)', visualLimit: '8 Hz coarse scan, 64 strong intervals refined at original frame PTS' });
  await write('cache/resource-summary.json', { pass: true, repeatedRequestAvoidsDownloadAndDecode: true, changedIdentityInvalidates: true, cacheBounds: repeat.cache, disposal: disposed, decodedFrameRetention: 0, maxSourceBytes: 100_000_000, maxRangeSeconds: 120, peakAnalysisSeconds: Math.max(...Object.values(results).map(r => r.resources.analysisMilliseconds)) / 1000 });
  console.log('PASS media cues: 12 real MP4 fixtures including unsupported codec and 1080p, corrupt/constant-energy controls, mapping at 24/25/30/60 fps, density/range, changed bytes and disposal');
} finally {
  await browser?.close({ silent: true }); await new Promise<void>(resolve => server.close(() => resolve()));
  assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep + 'eddy-media-cues-')); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
