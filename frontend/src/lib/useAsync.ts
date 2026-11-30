import { DependencyList, useCallback, useEffect, useRef, useState } from "react";

import { errorMessage } from "./api";

export interface AsyncState<T> {
  data: T | undefined;
  error: string | null;
  /** True only before the first result; refetches keep the previous data on screen. */
  loading: boolean;
  refreshing: boolean;
  reload: () => Promise<void>;
  setData: (updater: (prev: T | undefined) => T | undefined) => void;
}

/**
 * Minimal data-fetching hook: loads on mount / when deps change, keeps the last
 * result while refetching (no flash), and optionally polls.
 */
export function useAsync<T>(fn: () => Promise<T>, deps: DependencyList, opts: { pollMs?: number | false } = {}): AsyncState<T> {
  const [data, setDataState] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const id = ++seq.current;
    setRefreshing(true);
    try {
      const result = await fnRef.current();
      if (id === seq.current) {
        setDataState(result);
        setError(null);
      }
    } catch (e) {
      if (id === seq.current) setError(errorMessage(e));
    } finally {
      if (id === seq.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    if (!opts.pollMs) return;
    const t = setInterval(() => void reload(), opts.pollMs);
    return () => clearInterval(t);
  }, [opts.pollMs, reload]);

  const setData = useCallback((updater: (prev: T | undefined) => T | undefined) => setDataState((p) => updater(p)), []);

  return { data, error, loading, refreshing, reload, setData };
}
