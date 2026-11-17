import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { digest } from './source-identity.mjs';
import { externalGates, recordRelease } from './release-record.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-release-recorder-'));
try {
  const empty = await recordRelease({ releaseId: 'missing-evidence', evidence: {}, root });
  assert.equal(empty.manifest.format, 'eddy-local-release-record'); assert.equal(empty.manifest.applicationName, 'Eddy');
  const historicalPath = path.join(root, 'historical-release.json');
  const historicalBytes = JSON.stringify({ format: 'kinemotion-local-release-record', applicationName: 'Kinemotion', source: { commit: '8bf6a5561110eedfdfa80dab407613b51f165f16' } });
  await writeFile(historicalPath, historicalBytes);
  assert.equal(JSON.parse(await readFile(historicalPath, 'utf8')).applicationName, 'Kinemotion');
  assert.equal(await readFile(historicalPath, 'utf8'), historicalBytes, 'Historical release evidence stays readable and byte-identical.');
  assert.equal(empty.manifest.source.commit, 'MISSING'); assert.equal(empty.manifest.source.dirtyTree, 'UNVERIFIED');
  for (const key of ['builtArtifact', 'benchmarkCorpus', 'checks', 'performance', 'failuresExclusions']) assert.equal(empty.manifest[key].status, 'MISSING');
  assert.equal(empty.manifest.migrations.ids, 'MISSING');
  assert.equal(empty.manifest.releaseCreatedAt, 'MISSING'); assert.equal(empty.manifest.buildConfiguration.status, 'MISSING');
  assert.equal(empty.manifest.deployment.at, 'MISSING');
  for (const field of ['identity', 'environment', 'configuration']) assert.equal(empty.manifest.deployment[field].status, 'MISSING');
  for (const gate of Object.keys(externalGates)) assert.equal(empty.manifest.externalGates[gate].status, gate === 'productionScheduler' ? 'SKIPPED' : 'UNVERIFIED');
  const emptyIndex = await readFile(empty.index, 'utf8');
  assert.doesNotMatch(emptyIndex, /\| PASS \|/); assert.match(emptyIndex, /Ticket 21 completion.*not inferred/);
  assert.ok(emptyIndex.includes(empty.manifestDigest));
  assert.equal(empty.manifestDigest, digest(await readFile(path.join(path.dirname(empty.index), 'manifest.json'))));

  const fakePass = await recordRelease({ releaseId: 'incomplete-pass', root, evidence: {
    source: { dirtyTree: true }, migrations: {},
    checks: [{ name: 'Missing check receipt', status: 'PASS' }], performance: [{ name: 'Unmeasured performance', status: 'PASS' }],
    externalGates: Object.fromEntries(Object.keys(externalGates).map(key => [key, { status: 'PASS' }])),
  } });
  assert.equal(fakePass.manifest.source.dirtyDiff.status, 'MISSING'); assert.equal(fakePass.manifest.source.dirtyDiffDigest, 'MISSING');
  assert.equal(fakePass.manifest.migrations.ids, 'MISSING');
  assert.equal(fakePass.manifest.checks.items[0].status, 'UNVERIFIED'); assert.equal(fakePass.manifest.performance.items[0].status, 'UNVERIFIED');
  assert.ok(Object.entries(fakePass.manifest.externalGates).every(([id, gate]) => gate.status === (id === 'productionScheduler' ? 'SKIPPED' : 'UNVERIFIED')));
  assert.doesNotMatch(await readFile(fakePass.index, 'utf8'), /\| PASS \|/);

  // Synthetic declarations test assembly; these are not real release/acceptance evidence.
  const ref = { id: 'synthetic-retained-receipt', location: 'https://evidence.example.test/immutable/receipt.json', sha256: 'a'.repeat(64) };
  const at = '2026-10-03T00:00:00.000Z';
  const performanceReceipt = { name: 'Synthetic measurement', status: 'PASS', at, evidence: ref, environment: ref, measurementDefinition: 'p95 milliseconds from synthetic samples' };
  const measurementCases = [{ p95Ms: null }, { sampleCount: 20, p95Ms: null }, { samples: [1, null] }, { p95Ms: 'UNAVAILABLE' }, {}, { p95Ms: 0, sampleCount: 20 }];
  const measurements = await recordRelease({ releaseId: 'measurement-cases', root, evidence: { performance: measurementCases.map(result => ({ ...performanceReceipt, result })) } });
  assert.deepEqual(measurements.manifest.performance.items.map(item => item.status), ['UNVERIFIED', 'UNVERIFIED', 'UNVERIFIED', 'UNVERIFIED', 'UNVERIFIED', 'PASS']);
  const evidence = {
    releaseId: 'supplied-evidence', releaseCreatedAt: at, buildConfiguration: ref,
    deployment: { at, identity: ref, environment: ref, configuration: ref },
    source: { commit: '0f5a8322cf39c5a2eb58e62d8be19297fbad54c5', dirtyTree: true, sourceTreeDigest: 'b'.repeat(64),
      dirtyDiffDigest: 'c'.repeat(64), dirtyDiff: ref, dependencyLock: ref, applicationVersion: 'synthetic-app', engineVersion: 'synthetic-engine' },
    builtArtifact: ref, benchmarkCorpus: ref, migrations: { ids: ['synthetic-migration'], evidence: ref },
    checks: [{ name: 'Synthetic deterministic fixture', command: 'node synthetic-check.mjs', status: 'PASS', at, evidence: ref }],
    performance: [{ name: 'Synthetic seek samples', status: 'FAIL', at, measurementDefinition: 'p95 of 20 fixture seeks, milliseconds', result: { p95Ms: 110, sampleCount: 20 }, evidence: ref, environment: ref }],
    failuresExclusions: ['Synthetic seek gate failed; excluded platform remains unqualified.'], externalGates: { productionScheduler: { status: 'NOT_RUN', notes: 'Local checks cannot prove scheduling.' }, browserQualification: { name: 'Synthetic additional browser gate', status: 'NOT_RUN' } },
  };
  const supplied = await recordRelease({ releaseId: evidence.releaseId, evidence, root });
  assert.equal(supplied.manifest.source.commit, evidence.source.commit); assert.equal(supplied.manifest.source.dirtyDiffDigest, evidence.source.dirtyDiffDigest);
  assert.equal(supplied.manifest.checks.items[0].status, 'PASS'); assert.equal(supplied.manifest.performance.items[0].status, 'FAIL');
  assert.deepEqual(supplied.manifest.performance.items[0].result, evidence.performance[0].result);
  assert.deepEqual(supplied.manifest.migrations.ids, evidence.migrations.ids);
  assert.equal(supplied.manifest.releaseCreatedAt, at); assert.equal(supplied.manifest.buildConfiguration.sha256, ref.sha256);
  assert.equal(supplied.manifest.deployment.at, at);
  for (const field of ['identity', 'environment', 'configuration']) assert.equal(supplied.manifest.deployment[field].sha256, ref.sha256);
  const suppliedIndex = await readFile(supplied.index, 'utf8');
  for (const label of ['Release creation time', 'Build configuration', 'Deployment time', 'Deployment identity', 'Deployment environment', 'Runtime configuration']) assert.ok(suppliedIndex.includes(label));
  assert.equal(supplied.manifest.externalGates.productionScheduler.status, 'NOT_RUN'); assert.equal(supplied.manifest.externalGates.humanBenchmarkPilot.status, 'UNVERIFIED');
  assert.equal(supplied.manifest.externalGates.remotionLicensing.status, 'UNVERIFIED');
  assert.equal(supplied.manifest.externalGates.browserQualification.status, 'NOT_RUN');
  assert.ok((await readFile(supplied.index, 'utf8')).includes('Synthetic seek gate failed'));
  await assert.rejects(recordRelease({ releaseId: evidence.releaseId, evidence, root }), /EEXIST/);
  assert.equal(digest(await readFile(path.join(path.dirname(supplied.index), 'manifest.json'))), supplied.manifestDigest, 'An existing release cannot be rewritten.');
  await assert.rejects(recordRelease({ releaseId: '../escape', evidence: {}, root }), /release ID/);
  await assert.rejects(recordRelease({ releaseId: 'bad-commit', evidence: { source: { commit: 'short' } }, root }), /exact 40/);
  await assert.rejects(recordRelease({ releaseId: 'mismatch', evidence, root }), /does not match/);
  await assert.rejects(recordRelease({ releaseId: 'bad-digest', evidence: { builtArtifact: { ...ref, sha256: 'bad' } }, root }), /SHA-256/);
  await assert.rejects(recordRelease({ releaseId: 'bad-dirty', evidence: { source: { dirtyTree: 'false' } }, root }), /true or false/);
  await assert.rejects(recordRelease({ releaseId: 'bad-checks', evidence: { checks: {} }, root }), /array/);
  await assert.rejects(recordRelease({ releaseId: 'bad-status', evidence: { checks: [{ status: 'OK' }] }, root }), /Use PASS/);

  const input = path.join(root, 'evidence.json'); await writeFile(input, '{}');
  const result = execFileSync(process.execPath, ['scripts/release-record.mjs', '--release-id', 'cli-scaffold', '--evidence', input, '--root', root], { encoding: 'utf8' });
  assert.equal(result.trim(), path.join(root, 'docs', 'releases', 'cli-scaffold', 'index.md'));
  assert.match(await readFile(result.trim(), 'utf8'), /MISSING/);
  assert.match(execFileSync(process.execPath, ['scripts/release-record.mjs', '--help'], { encoding: 'utf8' }), /--evidence/);
  console.log('Release recorder checks passed: missing evidence, false-pass rejection, exact supplied identities, failures/exclusions, external gates, digest, immutable records and direct CLI.');
} finally {
  assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(root).startsWith('eddy-release-recorder-'));
  await rm(root, { recursive: true, force: true });
}
