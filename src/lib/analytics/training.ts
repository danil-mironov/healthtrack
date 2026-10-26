import { activityInfo } from '@shared/workout-types.ts';
import { addDays, dateRange, dayNum, weekStart } from '@shared/time.ts';
import type { HealthData, SetView } from '../data/dataset.ts';
import { MUSCLE_LABELS, muscleOf, type MuscleGroup } from './muscles.ts';
import { linearRegression, mean } from './stats.ts';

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
