// Plain-text payload of the HealthTrack iOS shortcut (see docs/automation.md and
// scripts/build-shortcut.ts).
//
// Shortcuts cannot cheaply turn a list of Health samples into JSON, but it can drop a list into
// text, one item per line. So the shortcut sends one block of lines per sample field:
//
//   HEALTHTRACK/1
//   now: 2026-10-26 14:05:00 +0300       ← Current Date
//   since: 2026-10-24 00:00:00 +0300     ← the shortcut asked for samples that start after this
//   number: 1234,5                        ← how this phone prints decimals
//   #steps start
//   2026-10-24 08:01:00 +0300
//   …
//   #steps end / #steps value / #steps unit / #steps source
//   #sleep start / #sleep end / #sleep value / #sleep source
//
// Line i of every block of a metric describes sample i. Samples go through the same cross-device
// de-duplication as the full export (aggregate.ts) and the same source policy
// (source-policy.ts). Days the window covers only partly are dropped, so a sync never replaces a
// complete day with a partial one.

import { DailyAggregator } from './aggregate.ts';
import { MIN_WATCH_COVERAGE } from './apple-health.ts';
import { METRIC_BY_KEY, type MetricDef } from './metrics.ts';
import { buildSleepNights, stageFromLabel, type SleepSegment } from './sleep.ts';
import { acceptsMetric, countIgnored } from './source-policy.ts';
import { addDays, localDateFromMs, localMinutesOfDay, parseTs, toIso, zonedLocalToUtc, type ParsedTs } from './time.ts';
import { emptyMeta, type DailyMetricRow, type FoodEntryRow, type NormalizedBatch } from './types.ts';
import { convertUnit } from './units.ts';

export function isShortcutText(text: string): boolean {
  return /^﻿?\s*HEALTHTRACK\/\d/.test(text);
}

// ---------------------------------------------------------------------------
// Numbers and dates as the phone prints them
// ---------------------------------------------------------------------------

/** Learns the decimal separator from how the phone printed 1234.5 ("1234,5", "1 234,5", "1,234.5"). */
export function numberParser(probe?: string): (raw: string) => number | null {
  const m = probe ? /^\D*1\D?234(\D)5\D*$/.exec(probe.trim()) : null;
  const decimal = m?.[1] === ',' || m?.[1] === '.' ? m[1] : null;
  return (raw) => {
    let s = raw.replace(/[\s   '’]/g, '').replace(/−/g, '-');
    const dec = decimal ?? (s.lastIndexOf(',') > s.lastIndexOf('.') ? ',' : '.');
    s = s.split(dec === ',' ? '.' : ',').join('');
    if (dec === ',') s = s.replace(',', '.');
    const n = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/i.exec(s);
    return n ? Number(n[0]) : null;
  };
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  янв: 1, фев: 2, мар: 3, апр: 4, мая: 5, май: 5, июн: 6, июл: 7, авг: 8, сен: 9, окт: 10, ноя: 11, дек: 12,
};

const pad = (n: number | string) => String(n).padStart(2, '0');

/**
 * Parses the dates the shortcut prints. It asks for "yyyy-MM-dd HH:mm:ss Z"; if a phone ignores
 * the format, the localized default ("26 окт. 2026 г., 14:05", "Oct 26, 2026 at 2:05 PM") is read
 * in the given time zone or UTC offset.
 */
export function dateParser(fallback: { timeZone?: string; offsetMin?: number } = {}): (raw: string) => ParsedTs | null {
  return (raw) => {
    const s = raw.replace(/[   ]/g, ' ').replace(/−/g, '-').trim();
    const direct = parseTs(s);
    if (direct) return direct;

    let y = 0;
    let mo = 0;
    let d = 0;
    let rest = s;
    let m: RegExpExecArray | null;
    if ((m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) [y, mo, d] = [+m[1], +m[2], +m[3]];
    else if ((m = /(\d{1,2})\.(\d{1,2})\.(\d{2,4})/.exec(s))) [d, mo, y] = [+m[1], +m[2], +m[3]];
    else if ((m = /(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(s))) {
      [mo, d, y] = [+m[1], +m[2], +m[3]];
      if (mo > 12) [mo, d] = [d, mo];
    } else if ((m = /(\d{1,2})\s+([a-zа-яё]{3,})\.?\s+(\d{4})/i.exec(s))) [d, mo, y] = [+m[1], MONTHS[m[2].slice(0, 3).toLowerCase()] ?? 0, +m[3]];
    else if ((m = /([a-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})/i.exec(s))) [mo, d, y] = [MONTHS[m[1].slice(0, 3).toLowerCase()] ?? 0, +m[2], +m[3]];
    if (!m || !mo || !d || mo > 12 || d > 31) return null;
    if (y < 100) y += 2000;
    rest = s.slice(m.index + m[0].length);

    let h = 0;
    let mi = 0;
    let se = 0;
    const t = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap])?\.?\s*m?\.?/i.exec(rest);
    if (t) {
      [h, mi, se] = [+t[1], +t[2], +(t[3] ?? 0)];
      const ap = t[4]?.toLowerCase();
      if (ap === 'p' && h < 12) h += 12;
      if (ap === 'a' && h === 12) h = 0;
    }
    const local = `${y}-${pad(mo)}-${pad(d)} ${pad(h)}:${pad(mi)}:${pad(se)}`;
    const z = /(?:GMT|UTC)\s*([+-])(\d{1,2})(?::?(\d{2}))?\s*$/i.exec(rest);
    if (z) {
      const sign = z[1] === '-' ? -1 : 1;
      return parseTs(local, sign * (+z[2] * 60 + +(z[3] ?? 0)));
    }
    if (fallback.timeZone) return zonedLocalToUtc(local, fallback.timeZone);
    return parseTs(local, fallback.offsetMin ?? 0);
  };
}

// ---------------------------------------------------------------------------
// Payload
// ---------------------------------------------------------------------------

export interface WorkoutStats {
  avg_hr: number | null;
  min_hr: number | null;
  max_hr: number | null;
  active_kcal: number | null;
}

export interface ShortcutSync {
  batch: NormalizedBatch;
  now: ParsedTs | null;
  /** Start of the window the shortcut asked Health for (null for hand-made payloads). */
  since: ParsedTs | null;
  /** Lines received per block, e.g. { "steps.start": 812 } — goes to the import log. */
  blocks: Record<string, number>;
  /** Heart rate and energy the watch measured during [fromMs, toMs] (for Strong sessions). */
  workoutStats(fromMs: number, toMs: number, offsetMin: number): WorkoutStats;
}

/** FatSecret writes every food of a meal at a fixed time: 08:00, 13:00, 18:00, 23:00. */
function mealAt(ms: number, offsetMin: number): string {
  const h = localMinutesOfDay(ms, offsetMin) / 60;
  if (h >= 4 && h < 11) return 'breakfast';
  if (h >= 11 && h < 16) return 'lunch';
  if (h >= 16 && h < 21) return 'dinner';
  return 'snack';
}

const FOOD_FIELD: Record<string, keyof FoodEntryRow> = {
  calories_in: 'kcal',
  protein: 'protein_g',
  fat: 'fat_g',
  carbs: 'carbs_g',
  fiber: 'fiber_g',
  sugar: 'sugar_g',
  saturated_fat: 'saturated_fat_g',
  sodium: 'sodium_mg',
  cholesterol: 'cholesterol_mg',
};

const r = (v: number | null | undefined, d = 1) =>
  v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d;

function isIdleStandHour(value: string): boolean {
  return /idle|ожидан|^1$/i.test(value.trim());
}

export function parseShortcutText(text: string, opts: { timeZone?: string } = {}): ShortcutSync {
  const meta = emptyMeta();
  const header: Record<string, string> = {};
  const groups = new Map<string, Map<string, string[]>>();
  let block: string[] | null = null;
  for (const rawLine of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const [key, field = 'value'] = line.slice(1).trim().toLowerCase().split(/\s+/);
      let g = groups.get(key);
      if (!g) groups.set(key, (g = new Map()));
      g.set(field, (block = []));
    } else if (block) block.push(line);
    else {
      const i = line.indexOf(':');
      if (i > 0) header[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
    }
  }

  const num = numberParser(header.number);
  const firstPass = dateParser({ timeZone: opts.timeZone });
  const now = header.now ? firstPass(header.now) : null;
  const date = dateParser({ timeZone: opts.timeZone, offsetMin: now?.offsetMin });
  const since = header.since ? date(header.since) : null;

  const agg = new DailyAggregator('interval');
  const sleepSegs: SleepSegment[] = [];
  const standHours = new Map<string, Set<number>>();
  const meals = new Map<string, FoodEntryRow>();
  const heartRate: [number, number][] = [];
  const sources = new Set<string>();
  const blocks: Record<string, number> = {};
  let badDates = 0;
  let badDateExample: string | null = null;

  for (const [key, fields] of groups) {
    for (const [f, lines] of fields) blocks[`${key}.${f}`] = lines.length;
    const starts = fields.get('start') ?? [];
    const n = starts.length;
    if (n === 0) continue;
    const column = (f: string): string[] | null | false => {
      const c = fields.get(f);
      if (!c) return null;
      return c.length === n ? c : false;
    };
    const ends = column('end');
    const values = column('value');
    const units = column('unit');
    const srcs = column('source');
    if (ends === false || values === false || units === false || srcs === false) {
      meta.warnings.push(`${key}: в блоках разное число строк (${[...fields].map(([f, l]) => `${f} ${l.length}`).join(', ')}) — блок пропущен`);
      continue;
    }
    const def: MetricDef | undefined = METRIC_BY_KEY.get(key);
    const special = key === 'sleep' || key === 'stand_hour' || key === 'mindful';
    if (!def && !special) {
      meta.skippedTypes[key] = (meta.skippedTypes[key] ?? 0) + n;
      continue;
    }

    for (let i = 0; i < n; i++) {
      const s = date(starts[i]);
      const e = ends ? date(ends[i]) : s;
      if (!s || !e) {
        badDates++;
        badDateExample ??= !s || !ends ? starts[i] : ends[i];
        continue;
      }
      const source = srcs ? srcs[i] : 'Shortcuts';
      sources.add(source);
      meta.records++;

      if (special) {
        if (!acceptsMetric(source, null)) {
          countIgnored(meta.ignored, source, key);
          continue;
        }
        if (key === 'sleep') {
          const stage = values ? stageFromLabel(values[i]) : null;
          if (stage && e.ms > s.ms) sleepSegs.push({ startMs: s.ms, endMs: e.ms, stage, source, offsetMin: s.offsetMin });
        } else if (key === 'stand_hour') {
          if (values && isIdleStandHour(values[i])) continue;
          let hours = standHours.get(s.date);
          if (!hours) standHours.set(s.date, (hours = new Set()));
          hours.add(Math.floor(localMinutesOfDay(s.ms, s.offsetMin) / 60));
        } else if (e.ms > s.ms) {
          agg.add(METRIC_BY_KEY.get('mindful_min')!, s.date, s.ms, e.ms, (e.ms - s.ms) / 60_000, source);
        }
        continue;
      }

      const metric = def!;
      if (!acceptsMetric(source, metric.key)) {
        countIgnored(meta.ignored, source, metric.key);
        continue;
      }
      const raw = values ? num(values[i]) : null;
      if (raw === null) continue;
      let unit = units ? units[i] : undefined;
      let v = raw;
      if (unit === 'count/s') {
        v *= 60;
        unit = 'count/min';
      }
      v = convertUnit(v, unit, metric.unit);
      if (metric.fraction && v > 0 && v <= 1 && metric.key !== 'walking_asymmetry') v *= 100;
      agg.add(metric, s.date, s.ms, e.ms, v, source);
      if (metric.key === 'heart_rate') heartRate.push([s.ms, v]);

      const field = FOOD_FIELD[metric.key];
      if (field) {
        // Shortcuts cannot read food names, so the diary gets one entry per meal (foods that
        // share a time) — replaced by single foods when a full export is imported (upsert_food).
        const foodSource = source.toLowerCase();
        const id = `${foodSource}|${s.ms}`;
        let meal = meals.get(id);
        if (!meal) {
          meal = {
            source: foodSource,
            external_id: `meal:${toIso(s.ms)}`,
            date: s.date,
            eaten_at: toIso(s.ms),
            meal: mealAt(s.ms, s.offsetMin),
            food_name: null,
            kcal: null,
            protein_g: null,
            fat_g: null,
            carbs_g: null,
            fiber_g: null,
            sugar_g: null,
            saturated_fat_g: null,
            sodium_mg: null,
            cholesterol_mg: null,
          };
          meals.set(id, meal);
        }
        (meal as unknown as Record<string, number | null>)[field] = ((meal[field] as number | null) ?? 0) + v;
      }
    }
  }

  if (badDates) meta.warnings.push(`Не удалось прочитать ${badDates} дат(ы), например «${badDateExample}»`);

  // The window starts at `since`: its first day is complete only if `since` is its midnight.
  // A night (dated by the morning it ends) lies inside the window if the window opened by noon
  // of the day before; the night that ends on the window's first day is usually cut off.
  const sinceMin = since ? localMinutesOfDay(since.ms, since.offsetMin) : 0;
  const firstDay = since ? (sinceMin < 1 ? since.date : addDays(since.date, 1)) : null;
  const complete = (d: string) => !firstDay || d >= firstDay;
  const completeNight = (d: string) => !since || addDays(d, -1) > since.date || (addDays(d, -1) === since.date && sinceMin <= 720);

  const daily: DailyMetricRow[] = agg.result().filter((row) => complete(row.date));
  for (const [d, hours] of standHours) {
    if (complete(d)) daily.push({ date: d, metric: 'stand_hours', value: hours.size, samples: hours.size, source: 'Apple Watch' });
  }
  const sleep = buildSleepNights(sleepSegs).filter((night) => completeNight(night.date));
  const food = [...meals.values()]
    .filter((m) => m.kcal !== null && complete(m.date))
    .map((m) => ({
      ...m,
      kcal: r(m.kcal, 1),
      protein_g: r(m.protein_g, 2),
      fat_g: r(m.fat_g, 2),
      carbs_g: r(m.carbs_g, 2),
      fiber_g: r(m.fiber_g, 2),
      sugar_g: r(m.sugar_g, 2),
      saturated_fat_g: r(m.saturated_fat_g, 2),
      sodium_mg: r(m.sodium_mg, 1),
      cholesterol_mg: r(m.cholesterol_mg, 1),
    }));

  for (const row of daily) meta.metrics[row.metric] = (meta.metrics[row.metric] ?? 0) + 1;
  meta.metrics.sleep = sleep.length;
  meta.metrics.food = food.length;
  const dates = [...daily.map((d) => d.date), ...sleep.map((s) => s.date)].sort();
  meta.firstDate = dates[0];
  meta.lastDate = dates.at(-1);
  meta.sources = [...sources].sort();

  heartRate.sort((a, b) => a[0] - b[0]);
  return {
    batch: { daily, sleep, workouts: [], rings: [], food, meta },
    now,
    since,
    blocks,
    workoutStats(fromMs, toMs, offsetMin) {
      let n = 0;
      let sum = 0;
      let min = Infinity;
      let max = -Infinity;
      for (const [t, v] of heartRate) {
        if (t < fromMs) continue;
        if (t > toMs) break;
        n++;
        sum += v;
        min = Math.min(min, v);
        max = Math.max(max, v);
      }
      const kcal = agg.windowTotal('active_energy', [localDateFromMs(fromMs, offsetMin), localDateFromMs(toMs, offsetMin)], fromMs, toMs);
      return {
        avg_hr: n >= 5 ? r(sum / n) : null,
        min_hr: n >= 5 ? r(min) : null,
        max_hr: n >= 5 ? r(max) : null,
        active_kcal: kcal && kcal.coverage >= MIN_WATCH_COVERAGE && kcal.value > 0 ? r(kcal.value, 1) : null,
      };
    },
  };
}
