import { useCallback, useEffect, useMemo, useRef } from 'react';

/** How long typing must pause before a field applies what was typed. Every typed field uses this, so none needs Enter. */
export const TYPING_GRACE_MS = 400;

/** One pending apply per field: each keystroke restarts the wait; cancel drops it; unmounting cancels. */
export function useTypingGrace() {
  const timer = useRef<number | null>(null);
  const cancel = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const schedule = useCallback((apply: () => void) => {
    cancel();
    timer.current = window.setTimeout(() => { timer.current = null; apply(); }, TYPING_GRACE_MS);
  }, [cancel]);
  useEffect(() => cancel, [cancel]);
  return useMemo(() => ({ schedule, cancel }), [schedule, cancel]);
}
