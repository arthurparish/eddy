import type { SessionEvent } from './compositionSession';

export function metrics(events: SessionEvent[], files: Record<string, string>, outcome: string) {
  const operationCounts: Record<string, number> = {};
  let editBuildInspectLoops = 0, selfRevisionPasses = 0;
  let wrote = false, built = false, inspected = false, wroteSinceInspection = false;
  let writesAfterInspection = 0, buildsAfterInspection = 0;
  for (const event of events) {
    operationCounts[event.event] = (operationCounts[event.event] ?? 0) + 1;
    if (event.event === 'source-write') {
      wrote = true; built = false;
      if (inspected) { writesAfterInspection++; wroteSinceInspection = true; }
    } else if (event.event === 'build-success') {
      if (wroteSinceInspection) { buildsAfterInspection++; selfRevisionPasses++; wroteSinceInspection = false; }
      if (wrote) built = true;
    } else if (event.event === 'preview-frame' || event.event === 'preview-playback') {
      inspected = true;
      if (built) { editBuildInspectLoops++; wrote = false; built = false; }
    }
  }
  const terminal = events.findLast(event => event.event === 'complete' || event.event === 'cancel');
  const complete = events.findLast(event => event.event === 'complete');
  return {
    outcome,
    elapsedMs: events.length > 1 ? Math.max(0, Date.parse(terminal?.at ?? events.at(-1)!.at) - Date.parse(events[0].at)) : 0,
    eventCount: events.length, operationCounts, editBuildInspectLoops,
    sourceReads: operationCounts['source-read'] ?? 0, sourceWrites: operationCounts['source-write'] ?? 0,
    successfulBuilds: operationCounts['build-success'] ?? 0, failedBuilds: operationCounts['build-failure'] ?? 0,
    exactFrameInspections: operationCounts['preview-frame'] ?? 0, playbackInspections: operationCounts['preview-playback'] ?? 0,
    capabilityQueries: operationCounts['capability-query'] ?? 0, errors: operationCounts.error ?? 0,
    retries: operationCounts.retry ?? 0, completed: Boolean(complete), cancelled: terminal?.event === 'cancel',
    inspections: (operationCounts['preview-frame'] ?? 0) + (operationCounts['preview-playback'] ?? 0),
    writesAfterInspection, buildsAfterInspection, selfRevisionPasses,
    playbackRanges: events.filter(event => event.event === 'preview-playback').map(event => event.details),
    finalSourceBytes: new TextEncoder().encode(JSON.stringify(files)).length,
    finalProjectRevision: (complete?.details as { projectRevision?: number } | undefined)?.projectRevision ?? null,
    hostUsage: null,
  };
}
