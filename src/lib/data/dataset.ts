// In-memory, indexed view over everything loaded for the user. Pages read series from here,
// including "virtual" metrics derived from sleep, workouts, sets, food and the journal.

import { METRIC_BY_KEY, METRICS } from '@shared/metrics.ts';
import { estimate1rm } from '@shared/strong.ts';
import { activityInfo } from '@shared/workout-types.ts';
import { addDays, dayNum, isValidTimeZone, localDateFromMs, localMinutesOfDay, todayKey, tzOffsetMin } from '@shared/time.ts';
import type { Point } from '../analytics/stats.ts';
import type {
  ActivityRing,
  FoodEntry,
  JournalEntry,
  Profile,
  RawDataset,
  SleepNight,
  StrengthSet,
  Workout,
} from './types.ts';

export interface DailyPoint {
  value: number;
  min: number | null;
  max: number | null;
}

export type MetricFormat = 'number' | 'clock' | 'hours';

export interface SeriesMeta {
  key: string;
  label: string;
  unitLabel: string;
  decimals: number;
  category: string;
  better?: 'up' | 'down';
  format?: MetricFormat;
  /** Sum over a period (steps) or average (heart rate). */
  periodAgg: 'sum' | 'avg';
}

const SUM_KEYS = new Set(['steps', 'distance', 'distance_cycling', 'distance_swimming', 'active_energy', 'basal_energy', 'exercise_min', 'flights', 'calories_in', 'workout_min', 'strength_volume', 'training_load']);

export const VIRTUAL_METRICS: SeriesMeta[] = [
  { key: 'sleep_hours', label: 'Сон', unitLabel: 'ч', decimals: 1, category: 'sleep', better: 'up', format: 'hours', periodAgg: 'avg' },
  { key: 'sleep_deep', label: 'Глубокий сон', unitLabel: 'мин', decimals: 0, category: 'sleep', better: 'up', periodAgg: 'avg' },
  { key: 'sleep_rem', label: 'REM-сон', unitLabel: 'мин', decimals: 0, category: 'sleep', better: 'up', periodAgg: 'avg' },
  { key: 'sleep_core', label: 'Базовый сон', unitLabel: 'мин', decimals: 0, category: 'sleep', periodAgg: 'avg' },
  { key: 'sleep_awake', label: 'Пробуждения', unitLabel: 'мин', decimals: 0, category: 'sleep', better: 'down', periodAgg: 'avg' },
  { key: 'sleep_efficiency', label: 'Эффективность сна', unitLabel: '%', decimals: 0, category: 'sleep', better: 'up', periodAgg: 'avg' },
  { key: 'bedtime', label: 'Отход ко сну', unitLabel: '', decimals: 0, category: 'sleep', format: 'clock', periodAgg: 'avg' },
  { key: 'waketime', label: 'Подъём', unitLabel: '', decimals: 0, category: 'sleep', format: 'clock', periodAgg: 'avg' },
  { key: 'workout_min', label: 'Время тренировок', unitLabel: 'мин', decimals: 0, category: 'training', better: 'up', periodAgg: 'sum' },
  { key: 'training_load', label: 'Тренировочная нагрузка', unitLabel: 'TRIMP', decimals: 0, category: 'training', periodAgg: 'sum' },
  { key: 'strength_volume', label: 'Тоннаж', unitLabel: 'кг', decimals: 0, category: 'training', better: 'up', periodAgg: 'sum' },
  { key: 'energy_out', label: 'Расход энергии', unitLabel: 'ккал', decimals: 0, category: 'nutrition', periodAgg: 'avg' },
  { key: 'energy_balance', label: 'Энергобаланс', unitLabel: 'ккал', decimals: 0, category: 'nutrition', periodAgg: 'avg' },
  { key: 'protein_per_kg', label: 'Белок на кг веса', unitLabel: 'г/кг', decimals: 2, category: 'nutrition', better: 'up', periodAgg: 'avg' },
  { key: 'move_pct', label: 'Кольцо «Подвижность»', unitLabel: '%', decimals: 0, category: 'activity', better: 'up', periodAgg: 'avg' },
  { key: 'mood', label: 'Настроение', unitLabel: '/5', decimals: 1, category: 'journal', better: 'up', periodAgg: 'avg' },
  { key: 'energy_level', label: 'Энергия', unitLabel: '/5', decimals: 1, category: 'journal', better: 'up', periodAgg: 'avg' },
  { key: 'stress', label: 'Стресс', unitLabel: '/5', decimals: 1, category: 'journal', better: 'down', periodAgg: 'avg' },
];

const META = new Map<string, SeriesMeta>([
  ...METRICS.map(
    (m) =>
      [
        m.key,
        {
          key: m.key,
          label: m.label,
          unitLabel: m.unitLabel,
          decimals: m.decimals,
          category: m.category,
          better: m.better,
          periodAgg: SUM_KEYS.has(m.key) ? 'sum' : 'avg',
        } satisfies SeriesMeta,
      ] as const,
  ),
  ...VIRTUAL_METRICS.map((m) => [m.key, m] as const),
]);

export function metricMeta(key: string): SeriesMeta {
  return META.get(key) ?? { key, label: key, unitLabel: '', decimals: 1, category: 'other', periodAgg: 'avg' };
}

export function allMetricMeta(): SeriesMeta[] {
  return [...META.values()];
}

export interface WorkoutView extends Workout {
  date: string;
  /** Local minutes since midnight at start. */
  startMinutes: number;
  load: number;
}

export interface SetView extends StrengthSet {
  date: string;
  e1rm: number | null;
}

const LOAD_FACTOR: Record<string, number> = {
  walking: 0.5,
  hiking: 0.8,
  strength: 0.8,
  functional_strength: 1.0,
  core: 0.7,
  running: 1.5,
  cycling: 1.2,
  swimming: 1.3,
  soccer: 1.6,
  basketball: 1.5,
  hiit: 1.8,
  yoga: 0.3,
  pilates: 0.5,
  flexibility: 0.3,
  cooldown: 0.3,
};

export class HealthData {
  readonly profile: Profile;
  readonly today: string;
  readonly daily = new Map<string, Map<string, DailyPoint>>();
  readonly sleep: SleepNight[];
  readonly sleepByDate = new Map<string, SleepNight>();
  readonly workouts: WorkoutView[];
  readonly workoutById = new Map<string, WorkoutView>();
  readonly sets: SetView[];
  readonly rings = new Map<string, ActivityRing>();
  readonly food: FoodEntry[];
  readonly foodByDate = new Map<string, FoodEntry[]>();
  readonly journal = new Map<string, JournalEntry>();
  readonly firstDate: string | null;
  readonly lastDate: string | null;
  private readonly virtual = new Map<string, Map<string, number>>();
  private readonly sortedDates = new Map<string, string[]>();

  constructor(raw: RawDataset) {
    this.profile = raw.profile;
    const tz = isValidTimeZone(raw.profile.timezone) ? raw.profile.timezone : 'UTC';
    this.today = todayKey(tz);

    for (const [metric, date, value, min, max] of raw.daily) {
      let m = this.daily.get(metric);
      if (!m) this.daily.set(metric, (m = new Map()));
      m.set(date, { value, min, max });
    }

    this.sleep = [...raw.sleep].sort((a, b) => a.date.localeCompare(b.date));
    for (const s of this.sleep) this.sleepByDate.set(s.date, s);
    for (const r of raw.rings) this.rings.set(r.date, r);
    this.estimateRings();
    this.food = [...raw.food].sort((a, b) => (a.eaten_at ?? a.date).localeCompare(b.eaten_at ?? b.date));
    for (const f of this.food) {
      let arr = this.foodByDate.get(f.date);
      if (!arr) this.foodByDate.set(f.date, (arr = []));
      arr.push(f);
    }
    for (const j of raw.journal) this.journal.set(j.date, j);

    // Workouts: local date and training load (TRIMP when heart rate is known)
    const age = this.age();
    const hrMax = age ? 208 - 0.7 * age : 190;
    const [k1, k2] = raw.profile.sex === 'female' ? [0.86, 1.67] : [0.64, 1.92];
    this.workouts = raw.workouts
      .map((w) => {
        const ms = Date.parse(w.start_at);
        const offset = w.tz_offset_min ?? tzOffsetMin(ms, tz);
        const date = w.local_start ? w.local_start.slice(0, 10) : localDateFromMs(ms, offset);
        const duration = w.duration_min ?? (w.end_at ? (Date.parse(w.end_at) - ms) / 60_000 : 0);
        let load: number;
        const rest = this.latestRaw('resting_hr', date, 60) ?? 60;
        if (w.avg_hr && hrMax > rest) {
          const hrr = Math.min(1, Math.max(0, (w.avg_hr - rest) / (hrMax - rest)));
          load = duration * hrr * k1 * Math.exp(k2 * hrr);
        } else {
          load = duration * (LOAD_FACTOR[w.activity_type] ?? 1);
        }
        return { ...w, date, startMinutes: localMinutesOfDay(ms, offset), load };
      })
      .sort((a, b) => a.start_at.localeCompare(b.start_at));
    for (const w of this.workouts) this.workoutById.set(w.id, w);

    this.sets = raw.sets.map((s) => ({
      ...s,
      date: this.workoutById.get(s.workout_id)?.date ?? s.performed_at.slice(0, 10),
      e1rm: s.set_type === 'warmup' || (s.reps ?? 0) > 15 ? null : estimate1rm(s.weight_kg, s.reps),
    }));

    this.buildVirtual();

    const all: string[] = [];
    for (const m of this.daily.values()) for (const d of m.keys()) all.push(d);
    for (const s of this.sleep) all.push(s.date);
    for (const w of this.workouts) all.push(w.date);
    all.sort();
    this.firstDate = all[0] ?? null;
    this.lastDate = all.at(-1) ?? null;
  }

  get isEmpty(): boolean {
    return this.firstDate === null;
  }

  age(onDate?: string): number | null {
    const b = this.profile.birth_date;
    if (!b) return null;
    const ref = onDate ?? todayKey();
    let age = Number(ref.slice(0, 4)) - Number(b.slice(0, 4));
    if (ref.slice(5) < b.slice(5, 10)) age--;
    return age;
  }

  private setVirtual(key: string, date: string, value: number): void {
    if (!Number.isFinite(value)) return;
    let m = this.virtual.get(key);
    if (!m) this.virtual.set(key, (m = new Map()));
    m.set(date, value);
  }

  private addVirtual(key: string, date: string, value: number): void {
    this.setVirtual(key, date, (this.virtual.get(key)?.get(date) ?? 0) + value);
  }

  private buildVirtual(): void {
    for (const s of this.sleep) {
      if (s.asleep_min > 0) this.setVirtual('sleep_hours', s.date, s.asleep_min / 60);
      if (s.deep_min !== null) this.setVirtual('sleep_deep', s.date, s.deep_min);
      if (s.rem_min !== null) this.setVirtual('sleep_rem', s.date, s.rem_min);
      if (s.core_min !== null) this.setVirtual('sleep_core', s.date, s.core_min);
      if (s.awake_min !== null) this.setVirtual('sleep_awake', s.date, s.awake_min);
      if (s.in_bed_min && s.asleep_min > 0) this.setVirtual('sleep_efficiency', s.date, Math.min(100, (s.asleep_min / s.in_bed_min) * 100));
      const offset = s.tz_offset_min ?? 0;
      if (s.sleep_start) {
        const m = localMinutesOfDay(Date.parse(s.sleep_start), offset);
        // hours relative to midnight: 23:30 → -0.5, 00:45 → 0.75
        this.setVirtual('bedtime', s.date, (m >= 12 * 60 ? m - 1440 : m) / 60);
      }
      if (s.sleep_end) this.setVirtual('waketime', s.date, localMinutesOfDay(Date.parse(s.sleep_end), offset) / 60);
    }
    for (const w of this.workouts) {
      this.addVirtual('workout_min', w.date, w.duration_min ?? 0);
      this.addVirtual('training_load', w.date, w.load);
    }
    for (const s of this.sets) {
      if (s.set_type !== 'warmup' && s.weight_kg && s.reps) this.addVirtual('strength_volume', s.date, s.weight_kg * s.reps);
    }
    const active = this.daily.get('active_energy');
    const basal = this.daily.get('basal_energy');
    if (active && basal) {
      for (const [date, a] of active) {
        const b = basal.get(date);
        if (b) this.setVirtual('energy_out', date, a.value + b.value);
      }
    }
    const intake = this.daily.get('calories_in');
    if (intake) {
      for (const [date, c] of intake) {
        const out = this.virtual.get('energy_out')?.get(date);
        if (out !== undefined && c.value > 0) this.setVirtual('energy_balance', date, c.value - out);
      }
    }
    const protein = this.daily.get('protein');
    if (protein) {
      for (const [date, p] of protein) {
        const w = this.latestRaw('weight', date, 30);
        if (w && p.value > 0) this.setVirtual('protein_per_kg', date, p.value / w);
      }
    }
    for (const r of this.rings.values()) {
      if (r.move_goal && r.move_goal > 0 && r.move_kcal !== null) this.setVirtual('move_pct', r.date, (r.move_kcal / r.move_goal) * 100);
    }
    for (const j of this.journal.values()) {
      if (j.mood !== null) this.setVirtual('mood', j.date, j.mood);
      if (j.energy !== null) this.setVirtual('energy_level', j.date, j.energy);
      if (j.stress !== null) this.setVirtual('stress', j.date, j.stress);
    }
  }

  /**
   * Rings come only with the full Apple Health export; the iOS shortcut sends the same quantities
   * (active energy, exercise minutes, stand hours). Days after the last exported ring get a ring
   * built from them, with the goals of that last ring.
   */
  private estimateRings(): void {
    let last: ActivityRing | null = null;
    for (const r of this.rings.values()) if (r.move_goal && (!last || r.date > last.date)) last = r;
    const move = this.daily.get('active_energy');
    if (!last || !move) return;
    for (const [date, point] of move) {
      if (date <= last.date || this.rings.has(date)) continue;
      this.rings.set(date, {
        date,
        move_kcal: point.value,
        move_goal: last.move_goal,
        exercise_min: this.daily.get('exercise_min')?.get(date)?.value ?? null,
        exercise_goal: last.exercise_goal,
        stand_hours: this.daily.get('stand_hours')?.get(date)?.value ?? null,
        stand_goal: last.stand_goal,
        estimated: true,
      });
    }
  }

  /** Latest stored value of a daily metric on or before `date`, within `maxAgeDays`. */
  private latestRaw(metric: string, date: string, maxAgeDays: number): number | null {
    const m = this.daily.get(metric);
    if (!m) return null;
    for (let i = 0; i <= maxAgeDays; i++) {
      const p = m.get(addDays(date, -i));
      if (p) return p.value;
    }
    return null;
  }

  private store(metric: string): Map<string, number | DailyPoint> | undefined {
    return this.virtual.get(metric) ?? this.daily.get(metric);
  }

  has(metric: string): boolean {
    return (this.store(metric)?.size ?? 0) > 0;
  }

  value(metric: string, date: string): number | null {
    const v = this.store(metric)?.get(date);
    if (v === undefined) return null;
    return typeof v === 'number' ? v : v.value;
  }

  point(metric: string, date: string): DailyPoint | null {
    const v = this.daily.get(metric)?.get(date);
    if (v) return v;
    const x = this.virtual.get(metric)?.get(date);
    return x === undefined ? null : { value: x, min: null, max: null };
  }

  dates(metric: string): string[] {
    let d = this.sortedDates.get(metric);
    if (!d) {
      d = [...(this.store(metric)?.keys() ?? [])].sort();
      this.sortedDates.set(metric, d);
    }
    return d;
  }

  /** Days with data, ascending. */
  series(metric: string, from?: string, to?: string): Point[] {
    const out: Point[] = [];
    for (const date of this.dates(metric)) {
      if ((from && date < from) || (to && date > to)) continue;
      out.push({ date, value: this.value(metric, date)! });
    }
    return out;
  }

  /** Values aligned to `dates` (null where missing). */
  dense(metric: string, dates: readonly string[]): (number | null)[] {
    const s = this.store(metric);
    return dates.map((d) => {
      const v = s?.get(d);
      return v === undefined ? null : typeof v === 'number' ? v : v.value;
    });
  }

  latest(metric: string, onOrBefore: string = this.today, maxAgeDays = Infinity): Point | null {
    const dates = this.dates(metric);
    for (let i = dates.length - 1; i >= 0; i--) {
      if (dates[i] > onOrBefore) continue;
      if (dayNum(onOrBefore) - dayNum(dates[i]) > maxAgeDays) return null;
      return { date: dates[i], value: this.value(metric, dates[i])! };
    }
    return null;
  }

  /** Mean of available values within [from, to] (or null). */
  avg(metric: string, from: string, to: string): number | null {
    const s = this.series(metric, from, to);
    return s.length ? s.reduce((a, p) => a + p.value, 0) / s.length : null;
  }

  total(metric: string, from: string, to: string): number {
    return this.series(metric, from, to).reduce((a, p) => a + p.value, 0);
  }

  workoutsBetween(from: string, to: string): WorkoutView[] {
    return this.workouts.filter((w) => w.date >= from && w.date <= to);
  }

  setsBetween(from: string, to: string): SetView[] {
    return this.sets.filter((s) => s.date >= from && s.date <= to);
  }

  activityLabel(type: string): string {
    return activityInfo(type).label;
  }
}

export function metricLabel(key: string): string {
  return metricMeta(key).label;
}

export function isDailyMetric(key: string): boolean {
  return METRIC_BY_KEY.has(key);
}
