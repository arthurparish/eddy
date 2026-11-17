export class StoreError extends Error {
  constructor(public status: number, message: string, public details?: { currentRevision: number }) { super(message); }
}
