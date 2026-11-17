import assert from 'node:assert/strict';
import { readMigratedStorage } from '../src/shared/namespaceMigration';
import { createProjectSnapshot, parseProjectSnapshot, projectSnapshotFilename } from '../src/editor/projectStorage';
import { evaluationHistory, rubric } from '../src/shared/benchmarkEvidence';
import { syntheticDocument } from '../tests/synthetic';
import { recoverBrowserDraft } from './browser-recovery-snapshot';

const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
for (const family of ['recovery.owner.project.v1', 'claim.session', 'claimRequest.session', 'executor.session', 'preview.project.session', 'preview-playback-rate.v1']) {
  const oldKey = `kinemotion.${family}`, key = `eddy.${family}`, value = JSON.stringify({ family, owner: 'owner', requestId: 'same-request' });
  storage.setItem(oldKey, value);
  assert.equal(readMigratedStorage(storage, key), value);
  assert.equal(storage.getItem(oldKey), null); assert.equal(storage.getItem(key), value);
  assert.equal(readMigratedStorage(storage, key), value, 'Migration is retry-safe.');
}
const oldKey = 'kinemotion.recovery.owner.other.v1', key = 'eddy.recovery.owner.other.v1';
storage.setItem(oldKey, 'unsent original');
assert.equal(readMigratedStorage({ ...storage, setItem: () => { throw new Error('quota'); } }, key), 'unsent original');
assert.equal(storage.getItem(oldKey), 'unsent original', 'Failed writes retain the original.');
assert.equal(readMigratedStorage({ ...storage, setItem: () => {} }, key), 'unsent original');
assert.equal(storage.getItem(oldKey), 'unsent original', 'Unverified copies must not delete originals.');
storage.setItem(key, 'current'); assert.equal(readMigratedStorage(storage, key), 'current'); assert.equal(storage.getItem(oldKey), 'unsent original', 'Conflicts never overwrite either value.');
assert.equal(readMigratedStorage(storage, 'eddy.recovery.other-owner.other.v1'), null, 'No owner-key fallback.');

const document = syntheticDocument();
const recovery = { unsentDocument: document, resolved: false, baseServerRevision: 7 };
const recoveryBytes = JSON.stringify(recovery);
const recovered = recoverBrowserDraft(recovery, document.id);
assert.equal(recovered.format, 'eddy-project-snapshot');
assert.deepEqual(recovered.document, document);
assert.equal(JSON.stringify(recovery), recoveryBytes, 'Offline recovery retains the original.');
assert.throws(() => recoverBrowserDraft(recovery, 'other-project'), /different project/);
assert.throws(() => recoverBrowserDraft({ unsentDocument: {} }, document.id), /valid unsentDocument/);
const snapshot = createProjectSnapshot({ projectId: document.id, projectTitle: document.name, baseSourceRevision: null, document });
assert.equal(snapshot.format, 'eddy-project-snapshot'); assert.match(projectSnapshotFilename(document.id, snapshot.exportedAt), /\.eddy\.json$/);
const historical = JSON.stringify({ ...snapshot, format: 'kinemotion-project-snapshot' });
assert.equal(parseProjectSnapshot(historical, document.id).format, 'eddy-project-snapshot');
assert.equal(JSON.parse(historical).format, 'kinemotion-project-snapshot', 'Downloaded evidence is not rewritten.');
assert.throws(() => parseProjectSnapshot(historical, 'other-project'), /different project/);
assert.throws(() => parseProjectSnapshot(JSON.stringify({ ...snapshot, formatVersion: 2 }), document.id), /current Eddy/);

const oldHistory = { ...evaluationHistory(null), format: 'kinemotion-evaluations', provenance: { application: { name: 'Kinemotion' }, rubric: 'kinemotion-rubric-1' } };
const bytes = JSON.stringify(oldHistory);
assert.equal(evaluationHistory(oldHistory), oldHistory, 'Historical evidence remains readable verbatim.');
assert.equal(JSON.stringify(oldHistory), bytes); assert.equal(evaluationHistory(null).format, 'eddy-evaluations'); assert.equal(rubric.version, 'eddy-rubric-1');
assert.throws(() => evaluationHistory({ ...oldHistory, version: 2 }), /Unsupported/);
console.log('Eddy namespace migration passed: scoped retry-safe browser transfers, failure preservation, immutable snapshot/evaluation reads and current writers.');
