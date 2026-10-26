// Payload of the HealthTrack iPhone app (ios/), which reads HealthKit directly.
//
//   * Metrics summed or averaged over a day arrive as daily values computed by HealthKit
//     statistics on the phone: Apple's own de-duplication across devices, with the sources
//     excluded by the source policy filtered out before the query.
//   * Metrics whose day value is a single reading (weight — the first one, VO₂ max — the last…)
//     arrive as samples and are aggregated here, like the full export.
//   * Sleep stages, workouts, food diary entries (with names) and Activity rings come as they are.
//
// Every sync re-sends a window of complete local days (`range`): the server upserts them, so a
// repeated or overlapping sync changes nothing.

import { DailyAggregator, round } from './aggregate.ts';
import { METRIC_BY_KEY } from './metrics.ts';
import { buildSleepNights, type SleepSegment, type SleepStage } from './sleep.ts';
import { acceptsFood, acceptsMetric, countIgnored, isStrongSource, restrictedApp } from './source-policy.ts';
import { parseTs, toIso } from './time.ts';
import {
  emptyMeta,
  normalizeMeal,
  type ActivityRingRow,
  type DailyMetricRow,
  type FoodEntryRow,
  type NormalizedBatch,
  type ProfileHints,
  type WorkoutRow,
} from './types.ts';
import { normalizeActivityType } from './workout-types.ts';

export const APP_FORMAT = 'healthtrack.app.v1';

export interface AppSample {
  metric: string;
  /** ISO 8601 with the UTC offset of the moment: "2026-10-25T08:01:00+03:00" */
  start: string;
  end: string;
  /** In the metric's canonical unit (metrics.ts). */
  value: number;
  source: string;
}

export interface AppSleepSample {
  start: string;
  end: string;
  stage: SleepStage;
  source: string;
}

export interface AppPayload {
  format: typeof APP_FORMAT;
  app?: { version?: string; device?: string; os?: string };
  /** Local days the payload covers completely. */
  range: { from: string; to: string };
  daily?: DailyMetricRow[];
  samples?: AppSample[];
  /** From noon of the day before `range.from`, so the first night is complete. */
  sleep?: AppSleepSample[];
  workouts?: Partial<WorkoutRow>[];
  food?: Partial<FoodEntryRow>[];
  rings?: ActivityRingRow[];
  profile?: ProfileHints;
}

export function isAppPayload(x: unknown): x is AppPayload {
  return (x as { format?: unknown } | null)?.format === APP_FORMAT;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const STAGES: ReadonlySet<string> = new Set(['in_bed', 'unspecified', 'awake', 'core', 'deep', 'rem']);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const numOrNull = (v: unknown) => (finite(v) ? v : null);
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

export function normalizeAppPayload(p: AppPayload): NormalizedBatch {
  const { from, to } = p.range ?? ({} as AppPayload['range']);
  if (!DAY.test(from ?? '') || !DAY.test(to ?? '') || from > to) throw new Error('range: ожидаются даты YYYY-MM-DD, from ≤ to');
  const inRange = (d: string) => d >= from && d <= to;
  const meta = emptyMeta();
  const sources = new Set<string>();

  // Daily values from HealthKit statistics
  const daily = new Map<string, DailyMetricRow>();
  for (const row of p.daily ?? []) {
    const def = METRIC_BY_KEY.get(row?.metric);
    if (!def) {
      meta.skippedTypes[String(row?.metric)] = (meta.skippedTypes[String(row?.metric)] ?? 0) + 1;
      continue;
    }
    if (!DAY.test(row.date) || !inRange(row.date) || !finite(row.value)) continue;
    meta.records++;
    // HealthKit statistics are raw doubles; store them like the export does
    const r = (v: unknown) => (finite(v) ? round(v, def.decimals + 2) : null);
    daily.set(`${def.key}|${row.date}`, {
      date: row.date,
      metric: def.key,
      value: r(row.value)!,
      min: r(row.min),
      max: r(row.max),
      samples: numOrNull(row.samples),
      source: str(row.source) ?? 'HealthKit',
    });
  }

  // Single readings aggregated here (first weigh-in of the day, last VO₂ max…)
  const agg = new DailyAggregator('interval');
  for (const s of p.samples ?? []) {
    const def = METRIC_BY_KEY.get(s?.metric);
    const start = parseTs(String(s?.start ?? ''));
    const end = parseTs(String(s?.end ?? '')) ?? start;
    if (!def || !start || !end || !finite(s.value)) continue;
    const source = str(s.source) ?? 'HealthKit';
    sources.add(source);
    meta.records++;
    if (!acceptsMetric(source, def.key)) {
      countIgnored(meta.ignored, source, def.key);
      continue;
    }
    agg.add(def, start.date, start.ms, end.ms, s.value, source);
  }
  for (const row of agg.result()) if (inRange(row.date)) daily.set(`${row.metric}|${row.date}`, row);

  // Sleep
  const segments: SleepSegment[] = [];
  for (const s of p.sleep ?? []) {
    const start = parseTs(String(s?.start ?? ''));
    const end = parseTs(String(s?.end ?? ''));
    if (!start || !end || !STAGES.has(s.stage)) continue;
    const source = str(s.source) ?? 'HealthKit';
    sources.add(source);
    meta.records++;
    if (!acceptsMetric(source, null)) {
      countIgnored(meta.ignored, source, 'sleep');
      continue;
    }
    segments.push({ startMs: start.ms, endMs: end.ms, stage: s.stage, source, offsetMin: start.offsetMin });
  }
  const sleep = buildSleepNights(segments).filter((n) => inRange(n.date));

  // Workouts: Strong sessions keep only what Strong knows; calories and heart rate come from
  // the watch, computed on the phone (metadata.kcal_derived / hr_derived).
  const workouts: WorkoutRow[] = [];
  for (const w of p.workouts ?? []) {
    const start = parseTs(String(w?.start_at ?? ''));
    if (!start) continue;
    const end = w.end_at ? parseTs(String(w.end_at)) : null;
    const sourceName = str(w.source_name) ?? 'HealthKit';
    sources.add(sourceName);
    if (restrictedApp(sourceName) && !isStrongSource(sourceName)) {
      countIgnored(meta.ignored, sourceName, 'workout');
      continue;
    }
    meta.records++;
    const strong = isStrongSource(sourceName);
    const localStart = str(w.local_start) ?? toIso(start.ms + start.offsetMin * 60_000).slice(0, 19).replace('T', ' ');
    workouts.push({
      start_at: toIso(start.ms),
      end_at: end ? toIso(end.ms) : null,
      local_start: localStart,
      tz_offset_min: numOrNull(w.tz_offset_min) ?? start.offsetMin,
      source: strong ? 'strong' : 'apple_health',
      source_name: sourceName,
      external_id: strong ? `strong:${localStart}` : (str(w.external_id) ?? `hk:${localStart}`),
      activity_type: normalizeActivityType(str(w.activity_type)),
      name: str(w.name),
      duration_min: numOrNull(w.duration_min),
      distance_km: numOrNull(w.distance_km),
      active_kcal: numOrNull(w.active_kcal),
      avg_hr: numOrNull(w.avg_hr),
      min_hr: numOrNull(w.min_hr),
      max_hr: numOrNull(w.max_hr),
      avg_mets: numOrNull(w.avg_mets),
      elevation_m: numOrNull(w.elevation_m),
      indoor: typeof w.indoor === 'boolean' ? w.indoor : null,
      hr_zones: Array.isArray(w.hr_zones) ? w.hr_zones : null,
      metadata: w.metadata && typeof w.metadata === 'object' ? w.metadata : {},
    });
  }

  // Food diary
  const food: FoodEntryRow[] = [];
  for (const f of p.food ?? []) {
    const source = str(f?.source);
    const externalId = str(f?.external_id);
    if (!source || !externalId || !DAY.test(String(f.date)) || !inRange(String(f.date))) continue;
    sources.add(source);
    if (!acceptsFood(source)) {
      countIgnored(meta.ignored, source, 'food');
      continue;
    }
    meta.records++;
    food.push({
      source: source.toLowerCase(),
      external_id: externalId,
      date: String(f.date),
      eaten_at: str(f.eaten_at),
      meal: normalizeMeal(str(f.meal)),
      food_name: str(f.food_name),
      kcal: numOrNull(f.kcal),
      protein_g: numOrNull(f.protein_g),
      fat_g: numOrNull(f.fat_g),
      carbs_g: numOrNull(f.carbs_g),
      fiber_g: numOrNull(f.fiber_g),
      sugar_g: numOrNull(f.sugar_g),
      saturated_fat_g: numOrNull(f.saturated_fat_g),
      sodium_mg: numOrNull(f.sodium_mg),
      cholesterol_mg: numOrNull(f.cholesterol_mg),
    });
  }

  const rings: ActivityRingRow[] = (p.rings ?? [])
    .filter((r) => DAY.test(String(r?.date)) && inRange(r.date))
    .map((r) => ({
      date: r.date,
      move_kcal: numOrNull(r.move_kcal),
      move_goal: numOrNull(r.move_goal),
      exercise_min: numOrNull(r.exercise_min),
      exercise_goal: numOrNull(r.exercise_goal),
      stand_hours: numOrNull(r.stand_hours),
      stand_goal: numOrNull(r.stand_goal),
    }));

  const profile: ProfileHints = {};
  if (p.profile?.birth_date && DAY.test(p.profile.birth_date)) profile.birth_date = p.profile.birth_date;
  if (p.profile?.sex === 'male' || p.profile?.sex === 'female') profile.sex = p.profile.sex;
  if (finite(p.profile?.height_cm) && p.profile.height_cm > 50 && p.profile.height_cm < 260) profile.height_cm = Math.round(p.profile.height_cm);

  const rows = [...daily.values()];
  for (const r of rows) meta.metrics[r.metric] = (meta.metrics[r.metric] ?? 0) + 1;
  meta.metrics.sleep = sleep.length;
  meta.metrics.workouts = workouts.length;
  meta.metrics.food = food.length;
  meta.firstDate = from;
  meta.lastDate = to;
  meta.sources = [...sources].sort();
  return { daily: rows, sleep, workouts, rings, food, profile, meta };
}
