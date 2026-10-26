import { addDays, dateRange, isoWeekday, weekStart } from '@shared/time.ts';
import type { HealthData } from '../data/dataset.ts';
import { mean } from './stats.ts';

export const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

/** Average value per ISO weekday (index 0 = Monday). */
export function weekdayProfile(data: HealthData, metric: string, from: string, to: string): (number | null)[] {
  const buckets: number[][] = [[], [], [], [], [], [], []];
  for (const p of data.series(metric, from, to)) buckets[isoWeekday(p.date) - 1].push(p.value);
  return buckets.map((b) => (b.length >= 2 ? mean(b) : null));
}

export interface Streak {
  current: number;
  best: number;
  bestEnd: string | null;
}

/** Consecutive days with metric ≥ goal. Today does not break the streak until it is over. */
export function streak(data: HealthData, metric: string, goal: number): Streak {
  const dates = data.dates(metric);
  if (!dates.length) return { current: 0, best: 0, bestEnd: null };
  let best = 0;
  let bestEnd: string | null = null;
  let run = 0;
  let prev: string | null = null;
  for (const d of dates) {
    const ok = (data.value(metric, d) ?? 0) >= goal;
    if (ok && prev && addDays(prev, 1) === d && run > 0) run++;
    else run = ok ? 1 : 0;
    if (run > best) {
      best = run;
      bestEnd = d;
    }
    prev = d;
  }
  let current = 0;
  let day = (data.value(metric, data.today) ?? 0) >= goal ? data.today : addDays(data.today, -1);
  while ((data.value(metric, day) ?? -1) >= goal) {
    current++;
    day = addDays(day, -1);
  }
  return { current, best, bestEnd };
}

export interface WeekBucket {
  week: string;
  total: number;
  avg: number | null;
  days: number;
}

export function weeklyBuckets(data: HealthData, metric: string, from: string, to: string): WeekBucket[] {
  const map = new Map<string, number[]>();
  for (const d of dateRange(weekStart(from), to)) {
    const w = weekStart(d);
    if (!map.has(w)) map.set(w, []);
  }
  for (const p of data.series(metric, weekStart(from), to)) map.get(weekStart(p.date))?.push(p.value);
  return [...map.entries()].map(([week, vals]) => ({
    week,
    total: vals.reduce((a, b) => a + b, 0),
    avg: mean(vals),
    days: vals.length,
  }));
}

export interface RingStats {
  days: number;
  move: number | null;
  exercise: number | null;
  stand: number | null;
  all: number | null;
}

/** Share of days each Apple Fitness ring was closed. */
export function ringClosure(data: HealthData, from: string, to: string): RingStats {
  let days = 0;
  let move = 0;
  let ex = 0;
  let exDays = 0;
  let stand = 0;
  let standDays = 0;
  let all = 0;
  for (const d of dateRange(from, to)) {
    const r = data.rings.get(d);
    if (!r || !r.move_goal) continue;
    days++;
    const m = (r.move_kcal ?? 0) >= r.move_goal;
    const e = r.exercise_goal ? (r.exercise_min ?? 0) >= r.exercise_goal : null;
    const s = r.stand_goal ? (r.stand_hours ?? 0) >= r.stand_goal : null;
    if (m) move++;
    if (e !== null) {
      exDays++;
      if (e) ex++;
    }
    if (s !== null) {
      standDays++;
      if (s) stand++;
    }
    if (m && e !== false && s !== false) all++;
  }
  return {
    days,
    move: days ? move / days : null,
    exercise: exDays ? ex / exDays : null,
    stand: standDays ? stand / standDays : null,
    all: days ? all / days : null,
  };
}
