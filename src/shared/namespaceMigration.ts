// Cutover reader only: remove browser migration after all retained local drafts/claims are transferred.
export function readMigratedStorage(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>, key: string): string | null {
  const current = storage.getItem(key);
  if (current !== null) return current;
  const oldKey = key.replace(/^eddy\./, 'kinemotion.');
  if (oldKey === key) return null;
  const old = storage.getItem(oldKey);
  if (old === null) return null;
  try {
    storage.setItem(key, old);
    if (storage.getItem(key) !== old) throw new Error('Browser storage copy was not verified.');
    storage.removeItem(oldKey);
  } catch { console.warn('Eddy browser namespace migration is pending; the original value is retained.'); }
  return old;
}
