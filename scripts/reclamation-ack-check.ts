import assert from 'node:assert/strict';
import { lifecycleFixture, proxy } from './lifecycle-fixture';
import { reclaimStaging } from '../sites-worker/projectLifecycle';
import { syntheticDocument } from '../tests/synthetic';

const f = await lifecycleFixture();
try {
  const { db, bucket, faultDb, ProjectStore } = f;
  await db.prepare('UPDATE store_maintenance SET reclamation_enabled = 1 WHERE id = 1').run();
  const count = async () => (await db.prepare('SELECT reclamations_active n FROM store_maintenance WHERE id = 1').first<{ n: number }>())!.n;
  const freeze = () => db.prepare('UPDATE store_maintenance SET mutations_enabled = 0 WHERE id = 1').run();
  for (const fault of ['lost-register', 'before-register', 'duplicate-register', 'lost-release', 'before-release', 'duplicate-release']) {
    let failed = false, mutated = false;
    const match = fault.endsWith('register') ? 'reclamations_active = reclamations_active + 1' : 'reclamations_active = reclamations_active - 1';
    const faulty = faultDb({
      lostStatement: fault.startsWith('lost') ? match : undefined,
      beforeStatement: async sql => {
        if (sql.includes(match)) mutated = true;
        if (!failed && (fault.startsWith('before') && sql.includes(match) || fault.startsWith('duplicate') && mutated && sql.includes('SELECT json_extract(reclamation_holders'))) {
          failed = true; throw new Error('Injected registration/release acknowledgement failure');
        }
      },
    });
    await reclaimStaging(faulty, bucket);
    assert.equal(await count(), 0, fault + ' must not leak or subtract another holder');
  }
  const project = await new ProjectStore(db, bucket, 'alice').create(syntheticDocument());
  await db.prepare("INSERT INTO asset_transfers (id,project_id,owner_id,key,state,active,created_at) VALUES ('reclamation-test',?,'alice',?,'failed',0,'now')")
    .bind(project.document.id, project.document.id + '/reclamation-test').run();
  const barrier = () => {
    let entered!: () => void, release!: () => void;
    return { entered: new Promise<void>(resolve => { entered = resolve; }), wait: new Promise<void>(resolve => { release = resolve; }), enter: () => entered(), release: () => release() };
  };
  const a = barrier(), b = barrier();
  const heldBucket = (gate: ReturnType<typeof barrier>) => proxy(bucket, { delete: async (...args: any[]) => { gate.enter(); await gate.wait; return bucket.delete(...args); } });
  const first = reclaimStaging(db, heldBucket(a)); await a.entered;
  const second = reclaimStaging(db, heldBucket(b)); await b.entered;
  assert.equal(await count(), 2); await assert.rejects(freeze(), /quiescent/);
  a.release(); await first;
  assert.equal(await count(), 1, 'Releasing one invocation preserves the other'); await assert.rejects(freeze(), /quiescent/);
  b.release(); await second; assert.equal(await count(), 0);
  await freeze();
  await assert.rejects(reclaimStaging(db, proxy(bucket, { delete: async () => { throw new Error('Frozen cleanup reached R2'); } })), /offline/);
  assert.equal(await count(), 0);
  await db.prepare('UPDATE store_maintenance SET mutations_enabled = 1 WHERE id = 1').run();
  const blockedRelease = faultDb({ beforeStatement: async sql => { if (sql.includes('reclamations_active = reclamations_active - 1')) throw new Error('Persistent release failure'); } });
  await assert.rejects(reclaimStaging(blockedRelease, bucket), /release.*pending/i);
  assert.equal(await count(), 1); await assert.rejects(freeze(), /quiescent/);
  await reclaimStaging(db, bucket);
  assert.equal(await count(), 1, 'Another invocation cannot clear an unidentified or stopped holder');
  assert.equal(Object.keys(JSON.parse((await db.prepare('SELECT reclamation_holders FROM store_maintenance WHERE id = 1').first<any>())!.reclamation_holders)).length, 1);
  await db.prepare('UPDATE store_maintenance SET reclamations_active = 0 WHERE id = 1').run();
  await assert.rejects(freeze(), /quiescent/, 'A retained holder independently fences capture even with a damaged counter');
  console.log('Reclamation acknowledgement checks passed: pre/post-commit faults, idempotent registration/release, concurrent holders, freeze fencing and persistent uncertainty.');
} finally { await f.close(); }
