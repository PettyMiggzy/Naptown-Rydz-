import { useCallback, useEffect, useRef, useState } from 'react';

/** Run `load` now and every `ms`; exposes the latest value, error and a manual reload. */
export function usePoll<T>(load: () => Promise<T>, ms: number, enabled = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const ref = useRef(load);
  ref.current = load;
  const reload = useCallback(async () => {
    try { setData(await ref.current()); setError(null); } catch (e) { setError(e as Error); }
  }, []);
  useEffect(() => {
    if (!enabled) return;
    reload();
    const t = setInterval(reload, ms);
    return () => clearInterval(t);
  }, [reload, ms, enabled]);
  return { data, error, reload };
}

/** Re-render every second (for countdowns). */
export function useNow(): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  return now;
}
