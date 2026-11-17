import type { CompositionSessionView, SourceSnapshot } from '../shared/compositionSession';
import type { capabilityIndex } from '../shared/compositionCapabilities';
export type { BuildView, SourceSnapshot } from '../shared/compositionSession';
export type SessionView = CompositionSessionView & { leaseUntil: number };
export type SessionContext = { session: SessionView; contract: string; capabilities: typeof capabilityIndex; source: SourceSnapshot; tools: string[] };
