import type { CompositionDocument } from '../src/editor/document';
import { validateDocument as validate } from '../src/shared/documentValidation';
import { StoreError } from './projectStore';
export function validateDocument(value: unknown): asserts value is CompositionDocument {
  try { validate(value); } catch(e) { throw new StoreError(400, String(e)); }
}
