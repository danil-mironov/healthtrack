import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { periodRange, previousRange, type DateRange, type PeriodKey } from '../lib/analytics/period.ts';
import { HealthData } from '../lib/data/dataset.ts';
import { generateInsights } from '../lib/insights/engine.ts';
import { readLocal, writeLocal } from '../lib/utils.ts';
import { useSession } from './session.tsx';

/** Loads and indexes everything for the signed-in user (cached for the session). */
export function useHealthData() {
  const { store, storeKey } = useSession();
  return useQuery({
    queryKey: ['dataset', storeKey],
    enabled: !!store,
    staleTime: 5 * 60_000,
    queryFn: async () => new HealthData(await store!.loadAll()),
  });
}

export function useInvalidateData() {
  const qc = useQueryClient();
  return useCallback(() => qc.invalidateQueries({ queryKey: ['dataset'] }), [qc]);
}

export function useExperiments() {
  const { store, storeKey } = useSession();
  return useQuery({
    queryKey: ['experiments', storeKey],
    enabled: !!store,
    staleTime: 5 * 60_000,
    queryFn: () => store!.listExperiments(),
  });
}

export function useInsights(data: HealthData | undefined) {
  const experiments = useExperiments().data;
  return useMemo(() => (data ? generateInsights(data, experiments) : []), [data, experiments]);
}

// ---------- Global period filter (persisted) ----------

const periodListeners = new Set<() => void>();
let currentPeriod = readLocal('ht:period', '30d') as PeriodKey;

export function setPeriod(p: PeriodKey): void {
  currentPeriod = p;
  writeLocal('ht:period', p);
  periodListeners.forEach((l) => l());
}

export function usePeriod(): [PeriodKey, (p: PeriodKey) => void] {
  const p = useSyncExternalStore(
    (cb) => {
      periodListeners.add(cb);
      return () => periodListeners.delete(cb);
    },
    () => currentPeriod,
  );
  return [p, setPeriod];
}

export function useRange(data: HealthData | undefined): { range: DateRange; prev: DateRange } | null {
  const [p] = usePeriod();
  return useMemo(() => {
    if (!data) return null;
    const range = periodRange(p, data.today, data.firstDate);
    return { range, prev: previousRange(range) };
  }, [data, p]);
}

// ---------- Theme ----------

export type ThemePref = 'system' | 'light' | 'dark';

function applyTheme(pref: ThemePref) {
  const dark = pref === 'dark' || (pref === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

export function useTheme(): [ThemePref, (t: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>(() => readLocal('ht:theme', 'system') as ThemePref);
  useEffect(() => {
    applyTheme(pref);
    if (pref !== 'system') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => applyTheme('system');
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [pref]);
  const update = useCallback((t: ThemePref) => {
    writeLocal('ht:theme', t);
    setPref(t);
  }, []);
  return [pref, update];
}
