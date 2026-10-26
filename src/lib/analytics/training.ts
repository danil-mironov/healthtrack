import { activityInfo } from '@shared/workout-types.ts';
import { addDays, dateRange, dayNum, weekStart } from '@shared/time.ts';
import type { HealthData, SetView } from '../data/dataset.ts';
import { MUSCLE_LABELS, muscleOf, type MuscleGroup } from './muscles.ts';
import { linearRegression, mean, median } from './stats.ts';

export interface Session {
  date: string;
  workoutId: string;
  sets: SetView[];
  bestE1rm: number | null;
  topWeight: number | null;
  topReps: number | null;
  volume: number;
  workSets: number;
}

const isWork = (s: SetView) => s.set_type !== 'warmup';

export function sessionsByExercise(data: HealthData): Map<string, Session[]> {
  const byEx = new Map<string, Map<string, SetView[]>>();
  for (const s of data.sets) {
    let w = byEx.get(s.exercise);
    if (!w) byEx.set(s.exercise, (w = new Map()));
    let arr = w.get(s.workout_id);
    if (!arr) w.set(s.workout_id, (arr = []));
    arr.push(s);
  }
  const out = new Map<string, Session[]>();
  for (const [ex, workouts] of byEx) {
    const sessions: Session[] = [];
    for (const [workoutId, sets] of workouts) {
      const work = sets.filter(isWork);
      let bestE1rm: number | null = null;
      let top: SetView | null = null;
      let volume = 0;
      for (const s of work) {
        if (s.e1rm !== null && (bestE1rm === null || s.e1rm > bestE1rm)) bestE1rm = s.e1rm;
        if (s.weight_kg && (!top || s.weight_kg > (top.weight_kg ?? 0) || (s.weight_kg === top.weight_kg && (s.reps ?? 0) > (top.reps ?? 0)))) top = s;
        volume += (s.weight_kg ?? 0) * (s.reps ?? 0);
      }
      sessions.push({
        date: sets[0].date,
        workoutId,
        sets: sets.sort((a, b) => a.set_order - b.set_order),
        bestE1rm,
        topWeight: top?.weight_kg ?? null,
        topReps: top?.reps ?? null,
        volume,
        workSets: work.length,
      });
    }
    out.set(ex, sessions.sort((a, b) => a.date.localeCompare(b.date)));
  }
  return out;
}

export interface ExerciseSummary {
  name: string;
  muscle: MuscleGroup;
  sessions: number;
  sets: number;
  firstDate: string;
  lastDate: string;
  bestE1rm: number | null;
  bestE1rmDate: string | null;
  bestWeight: number | null;
  lastE1rm: number | null;
  /** e1RM trend over the last 12 weeks, % per month. */
  trendPct: number | null;
  /** No new e1RM best for 6+ weeks while training it regularly. */
  plateau: boolean;
}

export function exerciseSummaries(data: HealthData, from: string, to: string): ExerciseSummary[] {
  const out: ExerciseSummary[] = [];
  for (const [name, all] of sessionsByExercise(data)) {
    const sessions = all.filter((s) => s.date <= to);
    const inRange = sessions.filter((s) => s.date >= from);
    if (!inRange.length) continue;
    let best: Session | null = null;
    for (const s of sessions) if (s.bestE1rm !== null && (!best || s.bestE1rm > best.bestE1rm!)) best = s;
    const recent = sessions.filter((s) => s.bestE1rm !== null && s.date > addDays(to, -84));
    let trendPct: number | null = null;
    if (recent.length >= 4) {
      const reg = linearRegression(
        recent.map((s) => dayNum(s.date)),
        recent.map((s) => s.bestE1rm!),
      );
      const m = mean(recent.map((s) => s.bestE1rm!));
      if (reg && m) trendPct = ((reg.slope * 30) / m) * 100;
    }
    const sixWeeks = addDays(to, -42);
    const plateau =
      !!best &&
      best.date < sixWeeks &&
      sessions.filter((s) => s.date >= sixWeeks).length >= 4 &&
      (trendPct === null || trendPct < 0.5);
    out.push({
      name,
      muscle: muscleOf(name).primary,
      sessions: inRange.length,
      sets: inRange.reduce((a, s) => a + s.workSets, 0),
      firstDate: sessions[0].date,
      lastDate: sessions.at(-1)!.date,
      bestE1rm: best?.bestE1rm ?? null,
      bestE1rmDate: best?.date ?? null,
      bestWeight: Math.max(0, ...sessions.map((s) => s.topWeight ?? 0)) || null,
      lastE1rm: [...sessions].reverse().find((s) => s.bestE1rm !== null)?.bestE1rm ?? null,
      trendPct,
      plateau,
    });
  }
  return out.sort((a, b) => b.sessions - a.sessions || a.name.localeCompare(b.name));
}

export interface PrEvent {
  date: string;
  exercise: string;
  kind: 'e1rm' | 'weight';
  value: number;
  weight: number;
  reps: number;
  previous: number;
}

/** New bests (estimated 1RM or heaviest weight) within the range. */
export function personalRecords(data: HealthData, from: string, to: string): PrEvent[] {
  const events: PrEvent[] = [];
  for (const [exercise, sessions] of sessionsByExercise(data)) {
    let bestE = 0;
    let bestW = 0;
    sessions.forEach((s, i) => {
      if (s.date > to) return;
      const top = s.sets.filter(isWork).reduce<SetView | null>((a, x) => (x.e1rm !== null && (!a || x.e1rm > (a.e1rm ?? 0)) ? x : a), null);
      const counts = i >= 2 && s.date >= from;
      if (top && s.bestE1rm !== null && s.bestE1rm > bestE * 1.005) {
        if (counts && bestE > 0) {
          events.push({ date: s.date, exercise, kind: 'e1rm', value: s.bestE1rm, weight: top.weight_kg ?? 0, reps: top.reps ?? 0, previous: bestE });
        }
        bestE = s.bestE1rm;
      }
      if (s.topWeight !== null && s.topWeight > bestW) {
        if (counts && bestW > 0 && !events.some((e) => e.date === s.date && e.exercise === exercise)) {
          events.push({ date: s.date, exercise, kind: 'weight', value: s.topWeight, weight: s.topWeight, reps: s.topReps ?? 0, previous: bestW });
        }
        bestW = s.topWeight;
      }
    });
  }
  return events.sort((a, b) => b.date.localeCompare(a.date));
}

export interface MuscleVolume {
  group: MuscleGroup;
  label: string;
  /** Average hard sets per week (secondary muscles count as half a set). */
  setsPerWeek: number;
  directSetsPerWeek: number;
}

export function muscleWeeklySets(data: HealthData, from: string, to: string): MuscleVolume[] {
  const weeks = Math.max(1, (dayNum(to) - dayNum(from) + 1) / 7);
  const direct = new Map<MuscleGroup, number>();
  const total = new Map<MuscleGroup, number>();
  for (const s of data.setsBetween(from, to)) {
    if (!isWork(s)) continue;
    const m = muscleOf(s.exercise);
    if (m.primary === 'cardio') continue;
    direct.set(m.primary, (direct.get(m.primary) ?? 0) + 1);
    total.set(m.primary, (total.get(m.primary) ?? 0) + 1);
    for (const sec of m.secondary) total.set(sec, (total.get(sec) ?? 0) + 0.5);
  }
  return [...total.entries()]
    .map(([group, n]) => ({ group, label: MUSCLE_LABELS[group], setsPerWeek: n / weeks, directSetsPerWeek: (direct.get(group) ?? 0) / weeks }))
    .sort((a, b) => b.setsPerWeek - a.setsPerWeek);
}

export interface TrainingWeek {
  week: string;
  sessions: number;
  minutes: number;
  volume: number;
  sets: number;
  load: number;
}

export function weeklyTraining(data: HealthData, from: string, to: string): TrainingWeek[] {
  const map = new Map<string, TrainingWeek>();
  for (const d of dateRange(weekStart(from), to)) {
    const w = weekStart(d);
    if (!map.has(w)) map.set(w, { week: w, sessions: 0, minutes: 0, volume: 0, sets: 0, load: 0 });
  }
  for (const w of data.workoutsBetween(weekStart(from), to)) {
    const b = map.get(weekStart(w.date));
    if (!b) continue;
    b.sessions++;
    b.minutes += w.duration_min ?? 0;
    b.load += w.load;
  }
  for (const s of data.setsBetween(weekStart(from), to)) {
    const b = map.get(weekStart(s.date));
    if (!b || !isWork(s)) continue;
    b.sets++;
    b.volume += (s.weight_kg ?? 0) * (s.reps ?? 0);
  }
  return [...map.values()];
}

/** Acute:chronic workload ratio — 7-day load vs average weekly load over 28 days. */
export function acwr(data: HealthData, date: string = data.today): { acute: number; chronic: number; ratio: number } | null {
  const loadOn = (d: string) => data.value('training_load', d) ?? 0;
  const acute = dateRange(addDays(date, -6), date).reduce((a, d) => a + loadOn(d), 0);
  const chronic = dateRange(addDays(date, -27), date).reduce((a, d) => a + loadOn(d), 0) / 4;
  if (chronic < 20) return null;
  return { acute, chronic, ratio: acute / chronic };
}

export function acwrZone(ratio: number): { label: string; tone: 'good' | 'warning' | 'serious' } {
  if (ratio > 1.5) return { label: 'Резкий скачок нагрузки', tone: 'serious' };
  if (ratio > 1.3) return { label: 'Нагрузка растёт', tone: 'warning' };
  if (ratio >= 0.8) return { label: 'Оптимальная зона', tone: 'good' };
  return { label: 'Нагрузка снижена', tone: 'warning' };
}

/** Heaviest weight lifted for each rep count (1–12). */
export function repMaxes(sessions: Session[]): { reps: number; weight: number; date: string }[] {
  const best = new Map<number, { weight: number; date: string }>();
  for (const s of sessions) {
    for (const set of s.sets) {
      if (!isWork(set) || !set.weight_kg || !set.reps || set.reps > 12) continue;
      const r = Math.round(set.reps);
      const prev = best.get(r);
      if (!prev || set.weight_kg > prev.weight) best.set(r, { weight: set.weight_kg, date: s.date });
    }
  }
  return [...best.entries()].sort((a, b) => a[0] - b[0]).map(([reps, v]) => ({ reps, ...v }));
}

export function activityMinutes(data: HealthData, from: string, to: string): { type: string; label: string; minutes: number; count: number }[] {
  const map = new Map<string, { minutes: number; count: number }>();
  for (const w of data.workoutsBetween(from, to)) {
    const v = map.get(w.activity_type) ?? { minutes: 0, count: 0 };
    v.minutes += w.duration_min ?? 0;
    v.count++;
    map.set(w.activity_type, v);
  }
  return [...map.entries()]
    .map(([type, v]) => ({ type, label: activityInfo(type).label, ...v }))
    .sort((a, b) => b.minutes - a.minutes);
}

// ---------------------------------------------------------------------------
// Progress charts
// ---------------------------------------------------------------------------

export type ProgressMetric = 'e1rm' | 'weight' | 'volume';

export interface ProgressPoint {
  date: string;
  value: number;
  /** Smoothed level: one heavy or light day does not move it much. */
  trend: number;
  /** A new best by more than 0.5 %, from the third session on (like personalRecords). */
  pr: boolean;
}

/** Half-width of the trend window, days. */
export const PROGRESS_BANDWIDTH = 28;

/**
 * Robust local linear regression (LOWESS: tricube weights within ±`bandwidth` days, one pass
 * that down-weights outliers such as a deload day). Unlike a moving average it does not lag
 * behind the sessions.
 */
export function lowess(xs: readonly number[], ys: readonly number[], bandwidth: number, iterations = 1): number[] {
  let robust = xs.map(() => 1);
  let fit: number[] = [];
  for (let it = 0; it <= iterations; it++) {
    fit = xs.map((x0) => {
      let sw = 0;
      let sx = 0;
      let sy = 0;
      let sxx = 0;
      let sxy = 0;
      for (let j = 0; j < xs.length; j++) {
        const d = Math.abs(xs[j] - x0);
        if (d >= bandwidth) continue;
        const w = (1 - (d / bandwidth) ** 3) ** 3 * robust[j];
        const x = xs[j] - x0;
        sw += w;
        sx += w * x;
        sy += w * ys[j];
        sxx += w * x * x;
        sxy += w * x * ys[j];
      }
      if (sw <= 0) return NaN;
      const den = sw * sxx - sx * sx;
      // the fitted line at x0 (or the weighted mean when all points share one day)
      return den > 1e-9 ? (sy * sxx - sx * sxy) / den : sy / sw;
    });
    if (it === iterations) break;
    const residuals = ys.map((y, i) => Math.abs(y - fit[i]));
    const scale = 6 * (median(residuals.filter(Number.isFinite)) ?? 0);
    if (scale <= 1e-9) break;
    robust = residuals.map((r) => (r < scale ? (1 - (r / scale) ** 2) ** 2 : 0));
  }
  return fit.map((f, i) => (Number.isFinite(f) ? f : ys[i]));
}

const PROGRESS_VALUE: Record<ProgressMetric, (s: Session) => number | null> = {
  e1rm: (s) => s.bestE1rm,
  weight: (s) => s.topWeight,
  volume: (s) => (s.volume > 0 ? s.volume : null),
};

/** One point per training day (two workouts on one day keep the better value). */
export function exerciseProgress(sessions: readonly Session[], metric: ProgressMetric = 'e1rm'): ProgressPoint[] {
  const byDate = new Map<string, number>();
  for (const s of sessions) {
    const v = PROGRESS_VALUE[metric](s);
    if (v !== null && Number.isFinite(v)) byDate.set(s.date, Math.max(v, byDate.get(s.date) ?? -Infinity));
  }
  const points = [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({ date, value }));
  const trend = lowess(
    points.map((p) => dayNum(p.date)),
    points.map((p) => p.value),
    PROGRESS_BANDWIDTH,
  );
  let best = -Infinity;
  return points.map((p, i) => {
    const pr = i >= 2 && p.value > best * 1.005;
    best = Math.max(best, p.value);
    return { date: p.date, value: p.value, trend: trend[i], pr };
  });
}

export interface ProgressChange {
  start: number;
  end: number;
  abs: number;
  pct: number;
  records: number;
}

/** How the trend moved over [from, to]: from the level coming into the window to the last session. */
export function progressChange(points: readonly ProgressPoint[], from: string, to: string): ProgressChange | null {
  const inRange = points.filter((p) => p.date >= from && p.date <= to);
  if (inRange.length < 2) return null;
  const before = points.filter((p) => p.date < from).at(-1);
  const start = before?.trend ?? inRange[0].trend;
  const end = inRange.at(-1)!.trend;
  return { start, end, abs: end - start, pct: start ? ((end - start) / start) * 100 : 0, records: inRange.filter((p) => p.pr).length };
}

export type ProgressRow = {
  date: string;
  value: number | null;
  trend: number | null;
  pr: number | null;
};

/**
 * Daily rows for a time-proportional chart: session values on their days, the trend
 * interpolated between sessions and broken across breaks longer than `gapDays`.
 */
export function progressRows(points: readonly ProgressPoint[], from: string, to: string, gapDays = 35): ProgressRow[] {
  const rows: ProgressRow[] = [];
  let i = 0;
  for (const date of dateRange(from, to)) {
    while (i < points.length && points[i].date < date) i++;
    const exact = points[i]?.date === date ? points[i] : null;
    const prev = points[i - 1];
    const next = points[i];
    let trend: number | null = exact?.trend ?? null;
    if (!exact && prev && next) {
      const span = dayNum(next.date) - dayNum(prev.date);
      if (span <= gapDays) trend = prev.trend + ((next.trend - prev.trend) * (dayNum(date) - dayNum(prev.date))) / span;
    }
    rows.push({ date, value: exact?.value ?? null, trend, pr: exact?.pr ? exact.value : null });
  }
  return rows;
}

export type ProgressState = 'growing' | 'plateau' | 'declining' | 'stable';

/** The badge agrees with the change shown next to it; plateau = no new best for 6+ weeks. */
export function progressState(summary: Pick<ExerciseSummary, 'plateau'>, change: ProgressChange | null): ProgressState {
  if (change && change.pct <= -3) return 'declining';
  if (change && change.pct >= 2) return 'growing';
  if (summary.plateau) return 'plateau';
  return 'stable';
}

export interface ProgressHighlight {
  summary: ExerciseSummary;
  points: ProgressPoint[];
  change: ProgressChange | null;
  state: ProgressState;
}

/** The most trained exercises of the window with their e1RM progress. */
export function progressHighlights(data: HealthData, from: string, to: string, limit = 6): ProgressHighlight[] {
  const sessions = sessionsByExercise(data);
  const out: ProgressHighlight[] = [];
  for (const summary of exerciseSummaries(data, from, to)) {
    if (summary.muscle === 'cardio') continue;
    const points = exerciseProgress(sessions.get(summary.name) ?? []).filter((p) => p.date <= to);
    if (points.filter((p) => p.date >= from).length < 3) continue;
    const change = progressChange(points, from, to);
    out.push({ summary, points, change, state: progressState(summary, change) });
    if (out.length >= limit) break;
  }
  return out;
}
