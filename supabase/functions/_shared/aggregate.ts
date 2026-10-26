// Turns raw samples into one row per (metric, local day).
//
// Cumulative metrics (steps, distance, energy…) are often recorded by several devices at the
// same time — e.g. iPhone and Apple Watch both count steps. Summing everything double counts,
// so we reproduce HealthKit's source-priority de-duplication: samples from a higher-priority
// source "cover" their time interval, and lower-priority samples only contribute the part of
// their interval that is not covered yet.

import type { DayAgg, MetricDef } from './metrics.ts';
import type { DailyMetricRow } from './types.ts';

/** Lower is better. Apple Watch > iPhone > everything else (third-party apps, scales…). */
export function sourceRank(source: string): number {
  const s = source.toLowerCase();
  if (s.includes('watch')) return 0;
  if (s.includes('iphone')) return 1;
  return 2;
}

interface CumBucket {
  starts: number[];
  ends: number[];
  values: number[];
  ranks: number[];
  sources: string[];
}

interface DiscBucket {
  sum: number;
  count: number;
  min: number;
  max: number;
  firstMs: number;
  first: number;
  lastMs: number;
  last: number;
  sources: Set<string>;
  /** bucket index → [sum, count], only for metrics with `bucketMinutes` */
  buckets?: Map<number, [number, number]>;
}

export type DedupeMode =
  /** Interval-based de-duplication (raw HealthKit samples with start/end). */
  | 'interval'
  /** Samples have no reliable intervals: take the source with the largest daily total. */
  | 'max-source'
  /** Data is already de-duplicated upstream (e.g. HealthKit statistics): plain sum. */
  | 'none';

export class DailyAggregator {
  private cum = new Map<string, Map<string, CumBucket>>();
  private disc = new Map<string, Map<string, DiscBucket>>();
  private defs = new Map<string, MetricDef>();
  private overrides = new Map<string, DailyMetricRow>();
  private sampleCount = 0;
  private readonly mode: DedupeMode;

  constructor(mode: DedupeMode = 'interval') {
    this.mode = mode;
  }

  get samples(): number {
    return this.sampleCount;
  }

  /** Adds a sample. `date` is the local day key, ms values are UTC epoch. */
  add(def: MetricDef, date: string, startMs: number, endMs: number, value: number, source: string): void {
    if (!Number.isFinite(value)) return;
    this.sampleCount++;
    this.defs.set(def.key, def);
    if (def.agg === 'sum') {
      let byDate = this.cum.get(def.key);
      if (!byDate) this.cum.set(def.key, (byDate = new Map()));
      let b = byDate.get(date);
      if (!b) byDate.set(date, (b = { starts: [], ends: [], values: [], ranks: [], sources: [] }));
      b.starts.push(startMs);
      b.ends.push(endMs < startMs ? startMs : endMs);
      b.values.push(value);
      b.ranks.push(sourceRank(source));
      b.sources.push(source);
    } else {
      this.addDiscrete(def, date, startMs, value, source);
    }
  }

  /** Adds a discrete observation, optionally with explicit min/max (e.g. aggregated heart rate). */
  addDiscrete(def: MetricDef, date: string, ms: number, value: number, source: string, min?: number, max?: number): void {
    if (!Number.isFinite(value)) return;
    this.defs.set(def.key, def);
    let byDate = this.disc.get(def.key);
    if (!byDate) this.disc.set(def.key, (byDate = new Map()));
    let b = byDate.get(date);
    if (!b) {
      byDate.set(
        date,
        (b = {
          sum: 0,
          count: 0,
          min: Infinity,
          max: -Infinity,
          firstMs: Infinity,
          first: NaN,
          lastMs: -Infinity,
          last: NaN,
          sources: new Set(),
        }),
      );
    }
    b.sum += value;
    b.count++;
    if (def.bucketMinutes) {
      const key = Math.floor(ms / (def.bucketMinutes * 60_000));
      b.buckets ??= new Map();
      const cell = b.buckets.get(key);
      if (cell) {
        cell[0] += value;
        cell[1]++;
      } else b.buckets.set(key, [value, 1]);
    }
    b.min = Math.min(b.min, min ?? value);
    b.max = Math.max(b.max, max ?? value);
    if (ms < b.firstMs) {
      b.firstMs = ms;
      b.first = value;
    }
    if (ms >= b.lastMs) {
      b.lastMs = ms;
      b.last = value;
    }
    b.sources.add(source);
  }

  /** Forces the final value of a metric for a day (e.g. official Activity ring totals). */
  override(row: DailyMetricRow): void {
    this.overrides.set(`${row.metric}|${row.date}`, row);
  }

  /** Merged time intervals covered by samples of a cumulative metric on a day. */
  coverage(metric: string, date: string): Interval[] {
    const b = this.cum.get(metric)?.get(date);
    return b ? mergeIntervals(b.starts.map((s, i) => [s, b.ends[i]] as Interval)) : [];
  }

  /**
   * De-duplicated total of a cumulative metric within [fromMs, toMs], e.g. the energy the watch
   * measured during a workout logged by an app that does not measure it. Samples are clipped to
   * the window in proportion to their overlap. `dates` are the day keys to look in. `coverage` is
   * the share of the window covered by samples: a watch that was not worn leaves gaps.
   */
  windowTotal(metric: string, dates: string[], fromMs: number, toMs: number): { value: number; coverage: number } | null {
    const byDate = this.cum.get(metric);
    if (!byDate || toMs <= fromMs) return null;
    const clip: CumBucket = { starts: [], ends: [], values: [], ranks: [], sources: [] };
    for (const date of new Set(dates)) {
      const b = byDate.get(date);
      if (!b) continue;
      for (let i = 0; i < b.values.length; i++) {
        const s = b.starts[i];
        const e = b.ends[i];
        let value: number;
        if (e > s) {
          const overlap = Math.min(e, toMs) - Math.max(s, fromMs);
          if (overlap <= 0) continue;
          value = (b.values[i] * overlap) / (e - s);
        } else if (s >= fromMs && s <= toMs) value = b.values[i];
        else continue;
        clip.starts.push(Math.max(s, fromMs));
        clip.ends.push(Math.min(Math.max(e, s), toMs));
        clip.values.push(value);
        clip.ranks.push(b.ranks[i]);
        clip.sources.push(b.sources[i]);
      }
    }
    if (!clip.values.length) return null;
    const covered = mergeIntervals(clip.starts.map((s, i) => [s, clip.ends[i]] as Interval)).reduce((a, [s, e]) => a + (e - s), 0);
    return { value: intervalDedupe(clip), coverage: covered / (toMs - fromMs) };
  }

  result(): DailyMetricRow[] {
    const out = new Map<string, DailyMetricRow>();
    for (const [key, byDate] of this.cum) {
      const def = this.defs.get(key)!;
      for (const [date, b] of byDate) {
        const value = this.mode === 'none' ? sum(b.values) : this.mode === 'max-source' ? maxSourceTotal(b) : intervalDedupe(b);
        out.set(`${key}|${date}`, {
          date,
          metric: key,
          value: round(value, def.decimals + 2),
          samples: b.values.length,
          source: summarizeSources(b.sources),
        });
      }
    }
    for (const [key, byDate] of this.disc) {
      const def = this.defs.get(key)!;
      for (const [date, b] of byDate) {
        const value = pickDiscrete(def.agg, b);
        out.set(`${key}|${date}`, {
          date,
          metric: key,
          value: round(value, def.decimals + 2),
          min: round(b.min, def.decimals + 2),
          max: round(b.max, def.decimals + 2),
          samples: b.count,
          source: summarizeSources([...b.sources]),
        });
      }
    }
    for (const [k, row] of this.overrides) out.set(k, row);
    return [...out.values()];
  }
}

function pickDiscrete(agg: DayAgg, b: DiscBucket): number {
  switch (agg) {
    case 'first':
      return b.first;
    case 'last':
      return b.last;
    case 'min':
      return b.min;
    case 'max':
      return b.max;
    default: {
      if (!b.buckets) return b.sum / b.count;
      let total = 0;
      for (const [s, n] of b.buckets.values()) total += s / n;
      return total / b.buckets.size;
    }
  }
}

function sum(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

function maxSourceTotal(b: CumBucket): number {
  const totals = new Map<string, number>();
  for (let i = 0; i < b.values.length; i++) totals.set(b.sources[i], (totals.get(b.sources[i]) ?? 0) + b.values[i]);
  return Math.max(...totals.values());
}

type Interval = [number, number];

/** Merges sorted-or-unsorted intervals into a sorted, non-overlapping list. */
export function mergeIntervals(list: Interval[]): Interval[] {
  if (list.length <= 1) return list.slice();
  const sorted = list.slice().sort((a, b) => a[0] - b[0]);
  const out: Interval[] = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i++) {
    const last = out[out.length - 1];
    const cur = sorted[i];
    if (cur[0] <= last[1]) last[1] = Math.max(last[1], cur[1]);
    else out.push([cur[0], cur[1]]);
  }
  return out;
}

/** Length of [s, e) covered by a sorted, merged interval list. */
export function coveredLength(covered: Interval[], s: number, e: number): number {
  // binary search the first interval whose end is after s
  let lo = 0;
  let hi = covered.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (covered[mid][1] <= s) lo = mid + 1;
    else hi = mid;
  }
  let total = 0;
  for (let i = lo; i < covered.length && covered[i][0] < e; i++) {
    total += Math.min(e, covered[i][1]) - Math.max(s, covered[i][0]);
  }
  return total;
}

function pointCovered(covered: Interval[], t: number): boolean {
  let lo = 0;
  let hi = covered.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (covered[mid][1] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo < covered.length && covered[lo][0] <= t;
}

function intervalDedupe(b: CumBucket): number {
  const n = b.values.length;
  const order = Array.from({ length: n }, (_, i) => i).sort((x, y) => b.ranks[x] - b.ranks[y] || b.starts[x] - b.starts[y]);
  let covered: Interval[] = [];
  let total = 0;
  let i = 0;
  while (i < n) {
    const rank = b.ranks[order[i]];
    const group: number[] = [];
    while (i < n && b.ranks[order[i]] === rank) group.push(order[i++]);
    for (const k of group) {
      const s = b.starts[k];
      const e = b.ends[k];
      if (covered.length === 0) {
        total += b.values[k];
      } else if (e > s) {
        const free = e - s - coveredLength(covered, s, e);
        total += (b.values[k] * Math.max(0, free)) / (e - s);
      } else if (!pointCovered(covered, s)) {
        total += b.values[k];
      }
    }
    covered = mergeIntervals(covered.concat(group.map((k) => [b.starts[k], b.ends[k]] as Interval)));
  }
  return total;
}

function summarizeSources(sources: Iterable<string>): string {
  const uniq = [...new Set(sources)];
  return uniq.length <= 3 ? uniq.join(', ') : `${uniq.slice(0, 3).join(', ')} +${uniq.length - 3}`;
}

export function round(v: number, decimals: number): number {
  if (!Number.isFinite(v)) return v;
  const f = 10 ** Math.max(0, decimals);
  return Math.round(v * f) / f;
}
