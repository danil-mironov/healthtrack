// Health Auto Export (iOS app) REST API payload → normalised rows.
// Format v2: { data: { metrics: [{ name, units, data: [{ date, qty, source }] }], workouts: [...] } }
// See docs/automation.md for the recommended automation settings.

import { DailyAggregator, type DedupeMode } from './aggregate.ts';
import { resolveMetric, METRIC_BY_KEY, type MetricDef } from './metrics.ts';
import { buildSleepNights, stageFromLabel, type SleepSegment } from './sleep.ts';
import { acceptsMetric, countIgnored } from './source-policy.ts';
import { parseTs, toIso } from './time.ts';
import { emptyMeta, type NormalizedBatch, type SleepNightRow, type WorkoutRow } from './types.ts';
import { convertUnit } from './units.ts';
import { normalizeActivityType } from './workout-types.ts';

// deno-lint-ignore no-explicit-any
type Json = any;

export function isHaePayload(x: unknown): boolean {
  const d = (x as Json)?.data;
  return !!d && typeof d === 'object' && (Array.isArray(d.metrics) || Array.isArray(d.workouts));
}

function numOrNull(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

/** { qty, units } | number | [{ qty }] → number in `to` units */
function quantity(v: Json, to: string, sumArray = true): number | null {
  if (v == null) return null;
  if (typeof v === 'number') return v;
  if (Array.isArray(v)) {
    if (!sumArray || v.length === 0) return null;
    let total = 0;
    for (const p of v) total += convertUnit(numOrNull(p?.qty) ?? 0, p?.units, to);
    return total;
  }
  const q = numOrNull(v.qty);
  return q === null ? null : convertUnit(q, v.units, to);
}

function hours(v: unknown, units: string | undefined): number {
  const n = numOrNull(v);
  if (n === null) return 0;
  return convertUnit(n, units ?? 'hr', 'min');
}

function fixFraction(def: MetricDef, value: number): number {
  // HAE usually reports percentages as 0–100, but guard against 0–1 fractions for metrics
  // where a value ≤ 1 % is physiologically implausible.
  if (def.fraction && def.key !== 'walking_asymmetry' && value > 0 && value <= 1) return value * 100;
  return value;
}

export interface HaeOptions {
  /** Raw (unsummarised) samples need cross-source de-duplication. */
  summarized?: boolean;
}

export function normalizeHae(payload: Json, opts: HaeOptions = {}): NormalizedBatch {
  const meta = emptyMeta();
  const mode: DedupeMode = opts.summarized === false ? 'max-source' : 'none';
  const agg = new DailyAggregator(mode);
  const sleepRows: SleepNightRow[] = [];
  const sleepSegments: SleepSegment[] = [];
  const sources = new Set<string>();
  const dates: string[] = [];

  for (const metric of (payload?.data?.metrics ?? []) as Json[]) {
    const name = String(metric?.name ?? '');
    const points: Json[] = Array.isArray(metric?.data) ? metric.data : [];
    if (!name || points.length === 0) continue;

    if (name === 'sleep_analysis') {
      for (const p of points) {
        if (p.source) sources.add(String(p.source));
        meta.records++;
        if (p.source && !acceptsMetric(String(p.source), null)) {
          countIgnored(meta.ignored, String(p.source), 'sleep');
          continue;
        }
        if (p.startDate && p.endDate && p.value !== undefined) {
          const s = parseTs(String(p.startDate));
          const e = parseTs(String(p.endDate));
          const stage = stageFromLabel(String(p.value));
          if (s && e && stage) sleepSegments.push({ startMs: s.ms, endMs: e.ms, stage, source: String(p.source ?? 'Health Auto Export'), offsetMin: s.offsetMin });
          continue;
        }
        const row = haeSleepNight(p, metric.units);
        if (row) sleepRows.push(row);
      }
      continue;
    }

    if (name === 'blood_pressure') {
      for (const p of points) {
        const ts = parseTs(String(p.date ?? ''));
        if (!ts) continue;
        meta.records++;
        const src = String(p.source ?? 'Health Auto Export');
        if (!acceptsMetric(src, 'bp_systolic')) {
          countIgnored(meta.ignored, src, 'blood_pressure');
          continue;
        }
        const sys = numOrNull(p.systolic);
        const dia = numOrNull(p.diastolic);
        if (sys !== null) agg.addDiscrete(METRIC_BY_KEY.get('bp_systolic')!, ts.date, ts.ms, sys, src);
        if (dia !== null) agg.addDiscrete(METRIC_BY_KEY.get('bp_diastolic')!, ts.date, ts.ms, dia, src);
        dates.push(ts.date);
      }
      continue;
    }

    const def = resolveMetric(name);
    if (!def) {
      meta.skippedTypes[name] = (meta.skippedTypes[name] ?? 0) + points.length;
      continue;
    }

    for (const p of points) {
      const ts = parseTs(String(p.date ?? p.startDate ?? ''));
      if (!ts) continue;
      meta.records++;
      const src = String(p.source ?? 'Health Auto Export');
      for (const s of src.split('|')) sources.add(s.trim());
      if (!acceptsMetric(src, def.key)) {
        countIgnored(meta.ignored, src, def.key);
        continue;
      }
      dates.push(ts.date);
      const units = p.units ?? metric.units;
      if (def.key === 'heart_rate' && (p.Avg !== undefined || p.avg !== undefined)) {
        const avg = numOrNull(p.Avg ?? p.avg);
        if (avg === null) continue;
        agg.addDiscrete(def, ts.date, ts.ms, avg, src, numOrNull(p.Min ?? p.min) ?? undefined, numOrNull(p.Max ?? p.max) ?? undefined);
        continue;
      }
      const qty = numOrNull(p.qty);
      if (qty === null) continue;
      const value = fixFraction(def, convertUnit(qty, units, def.unit));
      const end = p.endDate ? parseTs(String(p.endDate)) : null;
      agg.add(def, ts.date, ts.ms, end?.ms ?? ts.ms, value, src);
    }
  }

  const sleep = [...sleepRows, ...buildSleepNights(sleepSegments)];
  const workouts: WorkoutRow[] = [];
  for (const w of (payload?.data?.workouts ?? []) as Json[]) {
    const row = haeWorkout(w);
    if (row) {
      workouts.push(row);
      dates.push(row.start_at.slice(0, 10));
      meta.records++;
    }
  }

  const daily = agg.result();
  for (const r of daily) meta.metrics[r.metric] = (meta.metrics[r.metric] ?? 0) + 1;
  for (const s of sleep) dates.push(s.date);
  dates.sort();
  meta.firstDate = dates[0];
  meta.lastDate = dates[dates.length - 1];
  meta.sources = [...sources].filter(Boolean);
  return { daily, sleep, workouts, rings: [], food: [], meta };
}

function haeSleepNight(p: Json, units: string | undefined): SleepNightRow | null {
  const sleepStart = p.sleepStart ? parseTs(String(p.sleepStart)) : null;
  const sleepEnd = p.sleepEnd ? parseTs(String(p.sleepEnd)) : null;
  const inBedStart = p.inBedStart ? parseTs(String(p.inBedStart)) : null;
  const inBedEnd = p.inBedEnd ? parseTs(String(p.inBedEnd)) : null;
  const day = sleepEnd?.date ?? inBedEnd?.date ?? (p.date ? parseTs(String(p.date))?.date : undefined);
  if (!day) return null;
  const core = hours(p.core, units);
  const deep = hours(p.deep, units);
  const rem = hours(p.rem, units);
  const stages = core + deep + rem;
  const asleepField = hours(p.asleep, units);
  const total = p.totalSleep !== undefined ? hours(p.totalSleep, units) : Math.max(asleepField, stages);
  const inBed = hours(p.inBed, units);
  if (total <= 0 && inBed <= 0) return null;
  const r1 = (v: number) => Math.round(v * 10) / 10;
  return {
    date: day,
    sleep_start: sleepStart ? toIso(sleepStart.ms) : null,
    sleep_end: sleepEnd ? toIso(sleepEnd.ms) : null,
    in_bed_start: inBedStart ? toIso(inBedStart.ms) : null,
    in_bed_end: inBedEnd ? toIso(inBedEnd.ms) : null,
    asleep_min: r1(total),
    in_bed_min: inBed > 0 ? r1(inBed) : null,
    deep_min: stages > 0 ? r1(deep) : null,
    core_min: stages > 0 ? r1(core) : null,
    rem_min: stages > 0 ? r1(rem) : null,
    awake_min: p.awake !== undefined ? r1(hours(p.awake, units)) : null,
    unspecified_min: stages > 0 && asleepField > 0 && asleepField < total ? r1(asleepField) : null,
    nap_min: null,
    tz_offset_min: (sleepStart ?? inBedStart ?? sleepEnd)?.offsetMin ?? null,
    source: p.source ? String(p.source) : 'Health Auto Export',
  };
}

function haeWorkout(w: Json): WorkoutRow | null {
  const start = parseTs(String(w?.start ?? w?.startDate ?? ''));
  if (!start) return null;
  const end = parseTs(String(w?.end ?? w?.endDate ?? ''));
  const durationSec = numOrNull(w.duration);
  const durationMin = durationSec !== null ? durationSec / 60 : end ? (end.ms - start.ms) / 60_000 : null;

  let avgHr = quantity(w.heartRate?.avg, 'bpm') ?? quantity(w.avgHeartRate, 'bpm');
  let maxHr = quantity(w.heartRate?.max, 'bpm') ?? quantity(w.maxHeartRate, 'bpm');
  let minHr = quantity(w.heartRate?.min, 'bpm');
  if (Array.isArray(w.heartRateData) && w.heartRateData.length) {
    const avgs = w.heartRateData.map((p: Json) => numOrNull(p.Avg ?? p.avg ?? p.qty)).filter((x: number | null) => x !== null) as number[];
    if (avgs.length) {
      avgHr ??= avgs.reduce((a, b) => a + b, 0) / avgs.length;
      maxHr ??= Math.max(...w.heartRateData.map((p: Json) => numOrNull(p.Max ?? p.max ?? p.qty) ?? 0));
      minHr ??= Math.min(...w.heartRateData.map((p: Json) => numOrNull(p.Min ?? p.min ?? p.qty) ?? Infinity));
    }
  }
  const brand = w.metadata?.HKWorkoutBrandName ?? w.metadata?.brandName;
  const location = typeof w.location === 'string' ? w.location.toLowerCase() : '';
  const indoor = typeof w.isIndoor === 'boolean' ? w.isIndoor : location ? location === 'indoor' || location === 'pool' : null;
  const round = (v: number | null, d = 1) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

  return {
    start_at: toIso(start.ms),
    end_at: end ? toIso(end.ms) : null,
    local_start: String(w.start).slice(0, 19),
    tz_offset_min: start.offsetMin,
    source: 'hae',
    source_name: 'Health Auto Export',
    external_id: w.id ? `hae:${w.id}` : null,
    activity_type: normalizeActivityType(String(w.name ?? 'other')),
    name: brand ? String(brand) : w.name ? String(w.name) : null,
    duration_min: round(durationMin, 2),
    distance_km: round(quantity(w.distance, 'km', false), 3),
    active_kcal: round(quantity(w.activeEnergyBurned ?? w.activeEnergy, 'kcal'), 1),
    avg_hr: round(avgHr),
    min_hr: round(minHr),
    max_hr: round(maxHr),
    avg_mets: round(quantity(w.intensity, 'MET', false), 2),
    elevation_m: round(quantity(w.elevationUp, 'm', false), 1),
    indoor,
    hr_zones: null,
    metadata: {
      ...(w.temperature ? { temperature_c: quantity(w.temperature, 'degC', false) } : {}),
      ...(w.humidity ? { humidity_pct: quantity(w.humidity, '%', false) } : {}),
      ...(w.id ? { hae_id: String(w.id) } : {}),
    },
  };
}
