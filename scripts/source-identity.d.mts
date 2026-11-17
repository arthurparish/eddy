export function digest(value: string | Uint8Array): string;
export function sourceIdentity(root?: string): { applicationName: string; sourceCommit: string; dirtyTree: boolean; sourceTreeDigest: string; dirtyDiffDigest: string | null;
  dependencyLockDigest: string; applicationVersion: string; engine: { name: string; version: string; build: string }; releaseId: null };
