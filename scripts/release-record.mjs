import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { digest } from './source-identity.mjs';

export const externalGates = {
  ticket17Restore: 'Ticket 17 restore acceptance',
  ticket18OperationalLimits: 'Ticket 18 operational limits',
  ticket19SecondUser: 'Ticket 19 second-user acceptance',
  productionScheduler: 'Production cleanup scheduling',
  remotionLicensing: 'Remotion licensing disposition',
  humanBenchmarkPilot: 'Independent human benchmark pilot and retained evaluation history',
};
const statuses = ['PASS', 'FAIL', 'NOT_RUN', 'MISSING', 'UNVERIFIED', 'SKIPPED'];
const text = value => typeof value === 'string' && value.trim() ? value.trim() : 'MISSING';
const sha = value => { if (value == null || value === '') return 'MISSING'; if (!/^[a-f0-9]{64}$/i.test(value)) throw Error('Evidence digests must be SHA-256 hex.'); return value.toLowerCase(); };
const date = value => { if (value == null || value === '') return 'MISSING'; if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw Error('Evidence dates must be valid date/time strings.'); return value; };
const reference = value => {
  if (!value) return { status: 'MISSING', id: 'MISSING', location: 'MISSING', sha256: 'MISSING' };
  const ref = { id: text(value.id), location: text(value.location), sha256: sha(value.sha256) };
  return { status: Object.values(ref).includes('MISSING') ? 'UNVERIFIED' : 'SUPPLIED', ...ref };
};
const list = (value, label) => { if (value == null) return []; if (!Array.isArray(value)) throw Error(`${label} must be an array.`); return value; };
const measurementState = value => {
  if (typeof value === 'number') return { measured: Number.isFinite(value), missing: !Number.isFinite(value) };
  if (value == null || typeof value === 'string' && (!value.trim() || /^(MISSING|UNVERIFIED|UNAVAILABLE|UNKNOWN|N\/A)$/i.test(value.trim()))) return { measured: false, missing: true };
  if (typeof value !== 'object') return { measured: false, missing: false };
  const children = Object.values(value).map(measurementState);
  return { measured: children.some(child => child.measured), missing: !children.length || children.some(child => child.missing) };
};
const outcome = (value, kind) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(`Invalid ${kind} record.`);
  if (value.status !== undefined && !statuses.includes(value.status)) throw Error('Use PASS, FAIL, NOT_RUN, MISSING, UNVERIFIED or SKIPPED.');
  const record = { name: text(value.name), status: value.status ?? 'MISSING', at: date(value.at), evidence: reference(value.evidence), notes: text(value.notes) };
  if (kind === 'check') record.command = text(value.command);
  if (kind === 'performance') {
    record.measurementDefinition = text(value.measurementDefinition);
    if (value.result != null && (typeof value.result !== 'object' || Array.isArray(value.result))) throw Error('Performance result must be an object of supplied measurements.');
    record.result = value.result && Object.keys(value.result).length ? value.result : 'MISSING';
    record.environment = reference(value.environment);
  }
  const measurement = kind === 'performance' ? measurementState(record.result) : null;
  if (record.status === 'PASS' && (record.name === 'MISSING' || record.at === 'MISSING' || record.evidence.status !== 'SUPPLIED'
    || kind === 'check' && record.command === 'MISSING'
    || kind === 'performance' && (measurement.missing || !measurement.measured || record.measurementDefinition === 'MISSING' || record.environment.status !== 'SUPPLIED'))) record.status = 'UNVERIFIED';
  return record;
};
const escape = value => String(value).replace(/[\\`*_{}\[\]<>()#|]/g, '\\$&').replace(/\r?\n/g, ' ');
const link = ref => ref.status === 'MISSING' ? 'MISSING' : `${ref.location === 'MISSING' ? escape(ref.id) + ' · location MISSING' : `[${escape(ref.id)}](<${encodeURI(ref.location).replaceAll('>', '%3E').replaceAll('<', '%3C')}>)`} · SHA-256 ${escape(ref.sha256)} · ${ref.status}`;

export async function recordRelease({ releaseId, evidence, root = process.cwd() }) {
  if (typeof releaseId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(releaseId)) throw Error('Use a release ID of 1–80 letters, digits, dots, underscores or hyphens, starting with a letter/digit.');
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) throw Error('Supply an evidence JSON object.');
  if (evidence.releaseId !== undefined && evidence.releaseId !== releaseId) throw Error('Evidence release ID does not match the requested record.');
  const source = evidence.source ?? {};
  if (source.commit !== undefined && !/^[a-f0-9]{40}$/i.test(source.commit)) throw Error('Supply an exact 40-character source commit.');
  if (source.dirtyTree !== undefined && typeof source.dirtyTree !== 'boolean') throw Error('dirtyTree must be true or false; omit it if unverified.');
  const checks = list(evidence.checks, 'checks').map(value => outcome(value, 'check'));
  const performance = list(evidence.performance, 'performance').map(value => outcome(value, 'performance'));
  const migrations = evidence.migrations ? { ids: evidence.migrations.ids == null ? 'MISSING' : list(evidence.migrations.ids, 'migration IDs').map(text), evidence: reference(evidence.migrations.evidence) } : { ids: 'MISSING', evidence: reference(null) };
  const manifest = {
    format: 'eddy-local-release-record', formatVersion: 1, applicationName: 'Eddy', releaseId, recordedAt: new Date().toISOString(),
    releaseCreatedAt: date(evidence.releaseCreatedAt), buildConfiguration: reference(evidence.buildConfiguration),
    deployment: { at: date(evidence.deployment?.at), identity: reference(evidence.deployment?.identity), environment: reference(evidence.deployment?.environment), configuration: reference(evidence.deployment?.configuration) },
    qualification: 'UNVERIFIED: local assembly of supplied evidence; Ticket 21 completion and deployment approval are not inferred.',
    referenceIntegrity: 'SUPPLIED digests/locations are declarations; the recorder does not fetch or authenticate external evidence. Retain linked artifacts outside source control at durable locations.',
    source: { commit: source.commit?.toLowerCase() ?? 'MISSING', dirtyTree: source.dirtyTree ?? 'UNVERIFIED', sourceTreeDigest: sha(source.sourceTreeDigest),
      dirtyDiffDigest: source.dirtyTree === false ? 'NOT_APPLICABLE' : sha(source.dirtyDiffDigest),
      dirtyDiff: source.dirtyTree === false ? { status: 'NOT_APPLICABLE' } : reference(source.dirtyDiff), dependencyLock: reference(source.dependencyLock),
      applicationVersion: text(source.applicationVersion), engineVersion: text(source.engineVersion) },
    builtArtifact: reference(evidence.builtArtifact), migrations, benchmarkCorpus: reference(evidence.benchmarkCorpus),
    checks: { status: checks.length ? 'SUPPLIED' : 'MISSING', items: checks }, performance: { status: performance.length ? 'SUPPLIED' : 'MISSING', items: performance },
    failuresExclusions: { status: Array.isArray(evidence.failuresExclusions) ? 'SUPPLIED' : 'MISSING', items: list(evidence.failuresExclusions, 'failuresExclusions').map(text) },
    externalGates: Object.fromEntries([...new Set([...Object.keys(externalGates), ...Object.keys(evidence.externalGates ?? {})])].map(id => {
      const supplied = evidence.externalGates?.[id], name = Object.hasOwn(externalGates, id) ? externalGates[id] : supplied?.name ?? id;
      const record = supplied ? outcome({ ...supplied, name }, 'gate') : { name, status: 'UNVERIFIED', at: 'MISSING', evidence: reference(null), notes: 'No acceptance evidence supplied.' };
      return [id, id === 'productionScheduler' && ['UNVERIFIED','MISSING'].includes(record.status) ? { ...record, status: 'SKIPPED', notes: 'managed Sites scheduler state not exposed' } : record];
    })),
  };
  const bytes = JSON.stringify(manifest, null, 2) + '\n';
  const rows = items => items.map(item => `| ${escape(item.name)} | ${item.status} | ${escape(item.at)} | ${link(item.evidence)} |`).join('\n');
  const table = items => `| Evidence | Outcome (supplied) | Date | Reference |\n| --- | --- | --- | --- |\n${rows(items)}`;
  const index = `# Release ${escape(releaseId)}\n\n${manifest.qualification}\n\nRecorded locally: ${manifest.recordedAt}\n\n[Identity and evidence manifest](manifest.json) · SHA-256 ${digest(bytes)}\n\n${manifest.referenceIntegrity}\n\n## Identity\n\n- Exact source commit: ${manifest.source.commit}\n- Dirty tree: ${manifest.source.dirtyTree}\n- Source-tree digest: ${manifest.source.sourceTreeDigest}\n- Dirty-diff identity: ${manifest.source.dirtyDiffDigest}\n- Retained dirty source difference: ${manifest.source.dirtyDiff.status === 'NOT_APPLICABLE' ? 'NOT_APPLICABLE (declared clean tree)' : link(manifest.source.dirtyDiff)}\n- Dependency lock: ${link(manifest.source.dependencyLock)}\n- Application / engine version: ${escape(manifest.source.applicationVersion)} / ${escape(manifest.source.engineVersion)}\n- Built artifact: ${link(manifest.builtArtifact)}\n- Migrations: ${Array.isArray(migrations.ids) ? migrations.ids.length ? migrations.ids.map(escape).join(', ') : 'None declared' : 'MISSING'} · ${link(migrations.evidence)}\n- Benchmark corpus: ${link(manifest.benchmarkCorpus)}\n\n## Deterministic checks\n\n${checks.length ? table(checks) : 'MISSING'}\n\nCommands and procedure details are retained in the manifest.\n\n## Measured performance\n\n${performance.length ? table(performance) : 'MISSING'}\n\nMeasurement definitions, supplied results, raw-sample references and environment references are retained in the manifest. No measurements or costs are inferred.\n\n## Known failures and exclusions\n\n${manifest.failuresExclusions.status === 'MISSING' ? 'MISSING' : manifest.failuresExclusions.items.length ? manifest.failuresExclusions.items.map(item => '- ' + escape(item)).join('\n') : 'None declared in supplied evidence (not independently verified).'}\n\n## External gates\n\n${table(Object.values(manifest.externalGates))}\n\nEvery missing gate remains UNVERIFIED. A local check does not prove restore, operational limits, second-user acceptance, production scheduling, licensing or a human pilot.\n`;
  const parent = path.resolve(root, 'docs', 'releases');
  await mkdir(parent, { recursive: true });
  const target = path.join(parent, releaseId);
  await mkdir(target); // A retained release record is immutable: amendments use a new release ID.
  await writeFile(path.join(target, 'manifest.json'), bytes, { flag: 'wx' });
  const releaseIdentity = `- Release creation time: ${escape(manifest.releaseCreatedAt)}\n- Build configuration: ${link(manifest.buildConfiguration)}\n- Deployment time: ${escape(manifest.deployment.at)}\n- Deployment identity: ${link(manifest.deployment.identity)}\n- Deployment environment: ${link(manifest.deployment.environment)}\n- Runtime configuration: ${link(manifest.deployment.configuration)}\n`;
  await writeFile(path.join(target, 'index.md'), index.replace('## Identity\n\n', '## Identity\n\n' + releaseIdentity), { flag: 'wx' });
  return { index: path.join(target, 'index.md'), manifest, manifestDigest: digest(bytes) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { 'release-id': { type: 'string' }, evidence: { type: 'string' }, root: { type: 'string' }, help: { type: 'boolean' } } });
    const usage = 'node scripts/release-record.mjs --release-id=<id> --evidence=<evidence.json> [--root=<repository>]';
    if (values.help) console.log(usage);
    else {
      if (!values['release-id'] || !values.evidence) throw Error(usage);
      if ((await stat(values.evidence)).size > 256 * 1024) throw Error('Evidence manifest exceeds 256 KiB. Supply references to raw artifacts.');
      const result = await recordRelease({ releaseId: values['release-id'], evidence: JSON.parse(await readFile(values.evidence, 'utf8')), root: values.root });
      console.log(result.index);
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
