// Simple JSON format for iOS Shortcuts and any custom script.
//
//   { "days": [ { "date": "2026-10-25", "steps": 12345, "weight": 82.4, "sleep_hours": 7.3 } ] }
//   { "date": "2026-10-25", "metrics": { "steps": 12345, "active_energy": 640 } }
//   { "samples": [ { "metric": "steps", "date": "2026-10-25", "value": 12345 } ] }
//
// Metric names may be our keys (see metrics.ts), Health Auto Export names or HealthKit identifiers.
// Values are expected in the canonical units of the metric (kg, km, kcal, min…); an optional
// "unit" on samples is converted.

import { resolveMetric } from './metrics.ts';
import { emptyMeta, type DailyMetricRow, type NormalizedBatch, type SleepNightRow } from './types.ts';
import { convertUnit, parseLooseNumber } from './units.ts';

// deno-lint-ignore no-explicit-any
type Json = any;

const SLEEP_KEYS: Record<string, keyof SleepNightRow> = {
  sleep_hours: 'asleep_min',
  sleep: 'asleep_min',
  asleep_hours: 'asleep_min',
  deep_hours: 'deep_min',
  core_hours: 'core_min',
  rem_hours: 'rem_min',
  awake_hours: 'awake_min',
  in_bed_hours: 'in_bed_min',
};

/** "2026-10-25", "25.10.2026", "2026-10-25T23:10:00+03:00" → "2026-10-25" */
export function parseDayKey(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s); // US M/D/YYYY
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return null;
}

export function isShortcutPayload(x: unknown): boolean {
  const o = x as Json;
  return !!o && typeof o === 'object' && (Array.isArray(o.days) || Array.isArray(o.samples) || (o.date && typeof o.metrics === 'object'));
}

export function normalizeShortcut(payload: Json, source = 'iOS Shortcuts'): NormalizedBatch {
  const meta = emptyMeta();
  const daily = new Map<string, DailyMetricRow>();
  const sleep = new Map<string, SleepNightRow>();

  const put = (date: string, name: string, raw: unknown, unit?: string) => {
    const lname = name.toLowerCase();
    const value = parseLooseNumber(raw);
    if (value === null) return;
    meta.records++;
    if (lname in SLEEP_KEYS) {
      const field = SLEEP_KEYS[lname];
      const minutes = unit ? convertUnit(value, unit, 'min') : value * 60;
      const row =
        sleep.get(date) ??
        ({
          date,
          sleep_start: null,
          sleep_end: null,
          in_bed_start: null,
          in_bed_end: null,
          asleep_min: 0,
          in_bed_min: null,
          deep_min: null,
          core_min: null,
          rem_min: null,
          awake_min: null,
          unspecified_min: null,
          nap_min: null,
          tz_offset_min: null,
          source,
        } satisfies SleepNightRow);
      (row as unknown as Record<string, unknown>)[field] = Math.round(minutes * 10) / 10;
      sleep.set(date, row);
      return;
    }
    const def = resolveMetric(name);
    if (!def) {
      meta.skippedTypes[name] = (meta.skippedTypes[name] ?? 0) + 1;
      return;
    }
    let v = unit ? convertUnit(value, unit, def.unit) : value;
    if (def.fraction && v > 0 && v <= 1 && def.key !== 'walking_asymmetry') v *= 100;
    daily.set(`${def.key}|${date}`, { date, metric: def.key, value: v, samples: 1, source });
  };

  const days: Json[] = Array.isArray(payload?.days) ? payload.days : payload?.date ? [{ date: payload.date, ...(payload.metrics ?? {}) }] : [];
  for (const d of days) {
    const date = parseDayKey(d?.date);
    if (!date) {
      meta.warnings.push(`Неверная дата: ${JSON.stringify(d?.date)}`);
      continue;
    }
    for (const [k, v] of Object.entries(d)) if (k !== 'date') put(date, k, v);
  }
  for (const s of (Array.isArray(payload?.samples) ? payload.samples : []) as Json[]) {
    const date = parseDayKey(s?.date);
    if (!date || !s?.metric) continue;
    put(date, String(s.metric), s.value, s.unit);
  }

  const rows = [...daily.values()];
  for (const r of rows) meta.metrics[r.metric] = (meta.metrics[r.metric] ?? 0) + 1;
  const dates = [...rows.map((r) => r.date), ...[...sleep.keys()]].sort();
  meta.firstDate = dates[0];
  meta.lastDate = dates[dates.length - 1];
  meta.sources = [source];
  return { daily: rows, sleep: [...sleep.values()], workouts: [], rings: [], food: [], meta };
}
