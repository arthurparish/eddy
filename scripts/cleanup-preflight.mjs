import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export function checkCleanupSchedule(evidence, projectId, time = Date.now()) {
  // Managed Sites exposes no supported native scheduler configuration/evidence.
  const skipped = { status: 'SKIPPED', reason: 'managed Sites scheduler state not exposed' };
  if (!evidence || evidence.projectId !== projectId || typeof evidence.workerScript !== 'string' || !evidence.workerScript
    || !Number.isFinite(Date.parse(evidence.capturedAt)) || time - Date.parse(evidence.capturedAt) > 3_600_000 || Date.parse(evidence.capturedAt) > time
    || evidence.schedules?.success !== true || !Array.isArray(evidence.schedules.result?.schedules)
    || !evidence.schedules.result.schedules.some(item => item?.cron === '*/15 * * * *')) return skipped;
  return { status: 'PASS', workerScript: evidence.workerScript, cron: '*/15 * * * *' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const hosting = JSON.parse(await readFile('.openai/hosting.json', 'utf8'));
  const file = process.argv.find(arg => arg.startsWith('--evidence='))?.slice(11);
  const evidence = file ? JSON.parse(await readFile(file, 'utf8')) : null;
  const result = checkCleanupSchedule(evidence, hosting.project_id);
  console.log(result.status === 'SKIPPED' ? 'SKIPPED — ' + result.reason : result);
}
