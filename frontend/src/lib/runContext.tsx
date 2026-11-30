import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";

import { errorMessage, fetchRuns, type ForecastRun, startRun } from "./api";

const IN_PROGRESS = new Set(["pending", "running", "forecasted", "recommending"]);

interface RunCtx {
  latest: ForecastRun | null;
  inProgress: boolean;
  /** Bumps whenever a run finishes, so pages can refetch their data. */
  completedTick: number;
  start: () => Promise<string | null>; // error message or null
  refresh: () => Promise<void>;
}

const Ctx = createContext<RunCtx>({ latest: null, inProgress: false, completedTick: 0, start: async () => null, refresh: async () => {} });
export const useRuns = () => useContext(Ctx);

/** Tracks the latest forecast run app-wide; polls every 4s while one is in progress. */
export function RunProvider({ children }: { children: ReactNode }) {
  const [latest, setLatest] = useState<ForecastRun | null>(null);
  const [completedTick, setCompletedTick] = useState(0);
  const prevStatus = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const runs = await fetchRuns();
      const run = runs[0] ?? null;
      setLatest(run);
      if (prevStatus.current && IN_PROGRESS.has(prevStatus.current) && run && !IN_PROGRESS.has(run.status)) {
        setCompletedTick((t) => t + 1);
      }
      prevStatus.current = run?.status ?? null;
    } catch {
      /* transient; next poll retries */
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const inProgress = latest ? IN_PROGRESS.has(latest.status) : false;
  useEffect(() => {
    if (!inProgress) return;
    const t = setInterval(() => void refresh(), 4000);
    return () => clearInterval(t);
  }, [inProgress, refresh]);

  const start = useCallback(async () => {
    try {
      const run = await startRun();
      setLatest(run);
      prevStatus.current = run.status;
      return null;
    } catch (e) {
      return errorMessage(e);
    }
  }, []);

  return <Ctx.Provider value={{ latest, inProgress, completedTick, start, refresh }}>{children}</Ctx.Provider>;
}
