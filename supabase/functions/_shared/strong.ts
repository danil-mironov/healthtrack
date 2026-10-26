// Strong app CSV export → workouts with sets.
// Columns (varies by app version): Date, Workout Name, Duration, Exercise Name, Set Order,
// Weight, Reps, Distance, Seconds, [Notes], [Workout Notes], [RPE], [Weight Unit], [Distance Unit].

import { parseCsv } from './csv.ts';
import { zonedLocalToUtc, toIso } from './time.ts';
import { convertUnit } from './units.ts';
import type { WorkoutRow } from './types.ts';

export type SetType = 'normal' | 'warmup' | 'drop' | 'failure';

export interface StrongSet {
  exercise: string;
  exercise_order: number;
  set_order: number;
  set_type: SetType;
  weight_kg: number | null;
  reps: number | null;
  distance_km: number | null;
  seconds: number | null;
  rpe: number | null;
  notes: string | null;
}

export interface StrongWorkout {
  /** Local wall-clock start, "YYYY-MM-DD HH:MM:SS" */
  local_start: string;
  name: string;
  duration_min: number | null;
  notes: string | null;
  sets: StrongSet[];
}

export interface StrongParseResult {
  workouts: StrongWorkout[];
  warnings: string[];
}

const COLS = {
  date: ['date', 'дата'],
  workout: ['workout name', 'название тренировки', 'тренировка'],
  duration: ['duration', 'длительность', 'продолжительность'],
  exercise: ['exercise name', 'упражнение', 'название упражнения'],
  setOrder: ['set order', 'порядок подхода', 'подход'],
  weight: ['weight', 'вес'],
  weightUnit: ['weight unit', 'единица веса'],
  reps: ['reps', 'повторения', 'повторы'],
  distance: ['distance', 'дистанция', 'расстояние'],
  distanceUnit: ['distance unit', 'единица расстояния'],
  seconds: ['seconds', 'секунды', 'время'],
  notes: ['notes', 'заметки'],
  workoutNotes: ['workout notes', 'заметки к тренировке'],
  rpe: ['rpe'],
};

function num(v: string | undefined): number | null {
  if (v === undefined) return null;
  const s = v.trim().replace(',', '.');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** "1h 32m" | "56m" | "35s" | "1h" | "01:32:00" | "5520" (seconds) → minutes */
export function parseStrongDuration(v: string | undefined): number | null {
  if (!v) return null;
  const s = v.trim();
  if (s === '') return null;
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s) / 60;
  const hms = /^(\d+):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (hms) return Number(hms[1]) * 60 + Number(hms[2]) + Number(hms[3] ?? 0) / 60;
  let total = 0;
  let matched = false;
  for (const m of s.matchAll(/(\d+(?:[.,]\d+)?)\s*(h|ч|m|м|мин|min|s|с|сек|sec)/gi)) {
    matched = true;
    const n = Number(m[1].replace(',', '.'));
    const u = m[2].toLowerCase();
    if (u === 'h' || u === 'ч') total += n * 60;
    else if (u.startsWith('s') || u.startsWith('с')) total += n / 60;
    else total += n;
  }
  return matched ? Math.round(total * 100) / 100 : null;
}

function normalizeLocal(date: string): string | null {
  // Accept "2024-10-13 12:02:48", "2024-10-13T12:02:48", "2024-10-13 12:02"
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?/.exec(date.trim());
  return m ? `${m[1]} ${m[2]}:${m[3] ?? '00'}` : null;
}

export function parseStrongCsv(text: string, opts: { defaultWeightUnit?: 'kg' | 'lb' } = {}): StrongParseResult {
  const warnings: string[] = [];
  const [header, ...rows] = parseCsv(text);
  if (!header) return { workouts: [], warnings: ['Пустой файл'] };
  const h = header.map((x) => x.trim().toLowerCase());
  const idx = (names: string[]) => h.findIndex((x) => names.includes(x));
  const col = Object.fromEntries(Object.entries(COLS).map(([k, names]) => [k, idx(names)])) as Record<keyof typeof COLS, number>;
  if (col.date < 0 || col.exercise < 0) {
    return { workouts: [], warnings: ['Не похоже на экспорт Strong: нет колонок Date и Exercise Name'] };
  }
  const get = (r: string[], i: number) => (i >= 0 ? r[i] : undefined);

  const byStart = new Map<string, StrongWorkout>();
  const exerciseOrder = new Map<string, Map<string, number>>();
  let skipped = 0;
  for (const r of rows) {
    const local = normalizeLocal(get(r, col.date) ?? '');
    const exercise = (get(r, col.exercise) ?? '').trim();
    if (!local || !exercise) {
      skipped++;
      continue;
    }
    let w = byStart.get(local);
    if (!w) {
      w = {
        local_start: local,
        name: (get(r, col.workout) ?? '').trim() || 'Тренировка',
        duration_min: parseStrongDuration(get(r, col.duration)),
        notes: (get(r, col.workoutNotes) ?? '').trim() || null,
        sets: [],
      };
      byStart.set(local, w);
      exerciseOrder.set(local, new Map());
    }
    const rawOrder = (get(r, col.setOrder) ?? '').trim();
    let setType: SetType = 'normal';
    let numericOrder: number | null = null;
    if (/^\d+$/.test(rawOrder)) numericOrder = Number(rawOrder);
    else if (/^w/i.test(rawOrder)) setType = 'warmup';
    else if (/^d/i.test(rawOrder)) setType = 'drop';
    else if (/^f/i.test(rawOrder)) setType = 'failure';
    else {
      // "Rest Timer" rows and other non-set rows
      continue;
    }
    const exOrders = exerciseOrder.get(local)!;
    if (!exOrders.has(exercise)) exOrders.set(exercise, exOrders.size + 1);
    const setOrder = numericOrder ?? w.sets.filter((s) => s.exercise === exercise).length + 1;

    const unitRaw = (get(r, col.weightUnit) ?? '').trim().toLowerCase();
    const weightUnit = unitRaw.startsWith('lb') ? 'lb' : unitRaw === 'kg' ? 'kg' : (opts.defaultWeightUnit ?? 'kg');
    const weight = num(get(r, col.weight));
    const distUnitRaw = (get(r, col.distanceUnit) ?? '').trim().toLowerCase();
    const distance = num(get(r, col.distance));
    const distanceKm =
      distance === null || distance === 0
        ? null
        : distUnitRaw === 'mi' || distUnitRaw === 'miles'
          ? convertUnit(distance, 'mi', 'km')
          : distUnitRaw === 'm' || distUnitRaw === 'meters'
            ? distance / 1000
            : distance;
    const reps = num(get(r, col.reps));
    const seconds = num(get(r, col.seconds));
    w.sets.push({
      exercise,
      exercise_order: exOrders.get(exercise)!,
      set_order: setOrder,
      set_type: setType,
      weight_kg: weight === null ? null : Math.round(convertUnit(weight, weightUnit, 'kg') * 1000) / 1000,
      reps: reps,
      distance_km: distanceKm,
      seconds: seconds === 0 ? null : seconds,
      rpe: num(get(r, col.rpe)),
      notes: (get(r, col.notes) ?? '').trim() || null,
    });
  }
  if (skipped) warnings.push(`Пропущено строк без даты или упражнения: ${skipped}`);
  const workouts = [...byStart.values()].sort((a, b) => a.local_start.localeCompare(b.local_start));
  return { workouts, warnings };
}

/** Builds the `workouts` row for a Strong workout (the sets go to `strength_sets`). */
export function strongWorkoutRow(w: StrongWorkout, timeZone: string): WorkoutRow | null {
  const start = zonedLocalToUtc(w.local_start, timeZone);
  if (!start) return null;
  const durationMin = w.duration_min && w.duration_min > 0 ? w.duration_min : null;
  return {
    start_at: toIso(start.ms),
    end_at: durationMin ? toIso(start.ms + durationMin * 60_000) : null,
    local_start: w.local_start,
    tz_offset_min: start.offsetMin,
    source: 'strong',
    source_name: 'Strong',
    external_id: `strong:${w.local_start}`,
    activity_type: 'strength',
    name: w.name,
    duration_min: durationMin,
    distance_km: null,
    active_kcal: null,
    avg_hr: null,
    min_hr: null,
    max_hr: null,
    avg_mets: null,
    elevation_m: null,
    indoor: true,
    hr_zones: null,
    metadata: w.notes ? { notes: w.notes } : {},
  };
}

/** Epley estimated one-rep max. Unreliable above ~12 reps, so callers may filter. */
export function estimate1rm(weightKg: number | null, reps: number | null): number | null {
  if (!weightKg || !reps || weightKg <= 0 || reps <= 0) return null;
  if (reps === 1) return weightKg;
  return weightKg * (1 + reps / 30);
}
