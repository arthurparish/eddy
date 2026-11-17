import { StoreError } from './projectStore';

export const pageSize = 50;
export function cursor(value: string | null): [string, string] | null {
  if (value === null) return null;
  try {
    const parts = JSON.parse(value);
    if (Array.isArray(parts) && parts.length === 2 && parts.every(part => typeof part === 'string' && part.length > 0 && part.length < 100)) return parts as [string, string];
  } catch { /* Invalid cursors are client errors. */ }
  throw new StoreError(400, 'Invalid page cursor.');
}
export function page<T>(rows: T[], key: (row: T) => [string, string]) {
  const items = rows.slice(0, pageSize);
  return { items, nextCursor: rows.length > pageSize ? JSON.stringify(key(items[items.length - 1])) : null };
}
