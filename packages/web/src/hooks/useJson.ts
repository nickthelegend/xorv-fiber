import { useCallback, useEffect, useRef, useState } from "react";
import { getJson, HttpError } from "../api/client";

export interface Loadable<T> {
  data: T | null;
  error: string | null;
  status: number | null;
  loading: boolean;
  refresh: () => void;
}

/** GET a JSON route, optionally re-polling. Keeps the last good data while a refresh runs or fails. */
export function useJson<T>(path: string | null, pollMs = 0): Loadable<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<number | null>(null);
  const [loading, setLoading] = useState<boolean>(!!path);
  const [tick, setTick] = useState(0);
  const pathRef = useRef(path);
  pathRef.current = path;

  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!path) return;
    const ctl = new AbortController();
    setLoading(true);
    getJson<T>(path, ctl.signal)
      .then((d) => {
        if (pathRef.current !== path) return;
        setData(d);
        setError(null);
        setStatus(200);
      })
      .catch((e: unknown) => {
        if (ctl.signal.aborted) return;
        setError(e instanceof Error ? e.message : String(e));
        setStatus(e instanceof HttpError ? e.status : null);
      })
      .finally(() => {
        if (!ctl.signal.aborted) setLoading(false);
      });
    return () => ctl.abort();
  }, [path, tick]);

  useEffect(() => {
    if (!path || !pollMs) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") setTick((t) => t + 1);
    }, pollMs);
    return () => window.clearInterval(id);
  }, [path, pollMs]);

  return { data, error, status, loading, refresh };
}
