import { useCallback, useRef, useState } from 'react';

type HistoryState<T> = {
  past: T[];
  present: T;
  future: T[];
};

export type HistoryUpdate<T> = T | ((current: T) => T);

const HISTORY_LIMIT = 100;
export const useEditorHistory = <T,>(initialValue: T) => {
  const [state, setState] = useState<HistoryState<T>>({ past: [], present: initialValue, future: [] });
  const continuousKey = useRef<string | null>(null);

  const commit = useCallback((next: HistoryUpdate<T>) => {
    continuousKey.current = null;
    setState((current) => {
      const value = typeof next === 'function' ? (next as (current: T) => T)(current.present) : next;
      if (Object.is(value, current.present)) return current;
      return { past: [...current.past.slice(-(HISTORY_LIMIT - 1)), current.present], present: value, future: [] };
    });
  }, []);

  const commitContinuous = useCallback((key: string, next: HistoryUpdate<T>) => {
    const continuing = continuousKey.current === key;
    continuousKey.current = key;
    setState((current) => {
      const value = typeof next === 'function' ? (next as (current: T) => T)(current.present) : next;
      if (Object.is(value, current.present)) return current;
      return {
        past: continuing ? current.past : [...current.past.slice(-(HISTORY_LIMIT - 1)), current.present],
        present: value,
        future: [],
      };
    });
  }, []);

  const endContinuous = useCallback((key?: string) => {
    if (!key || continuousKey.current === key) continuousKey.current = null;
  }, []);

  const undo = useCallback(() => {
    continuousKey.current = null;
    setState((current) => {
      const previous = current.past[current.past.length - 1];
      if (!previous) return current;
      return {
        past: current.past.slice(0, -1),
        present: previous,
        future: [current.present, ...current.future].slice(0, HISTORY_LIMIT),
      };
    });
  }, []);

  const redo = useCallback(() => {
    continuousKey.current = null;
    setState((current) => {
      const next = current.future[0];
      if (!next) return current;
      return {
        past: [...current.past.slice(-(HISTORY_LIMIT - 1)), current.present],
        present: next,
        future: current.future.slice(1),
      };
    });
  }, []);

  const reset = useCallback((next: T) => {
    continuousKey.current = null;
    const resetState = { past: [], present: next, future: [] };
    setState(resetState);
  }, []);

  return {
    value: state.present,
    commit,
    commitContinuous,
    endContinuous,
    undo,
    redo,
    reset,
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
  };
};
