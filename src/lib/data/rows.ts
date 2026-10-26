// Builders for chart rows (one object per day / week) from the dataset.

import { addDays, dateRange, weekStart } from '@shared/time.ts';
import { rollingMean } from '../analytics/stats.ts';
import type { HealthData } from './dataset.ts';

export type ChartRow = { date: string } & Record<string, number | null | [number, number] | string>;

/** One row per day in [from, to] with the requested metrics (`key → metric`). */
export function dailyRows(data: HealthData, from: string, to: string, metrics: Record<string, string>): ChartRow[] {
  const dates = dateRange(from, to);
  const cols = Object.entries(metrics).map(([key, metric]) => [key, data.dense(metric, dates)] as const);
  return dates.map((date, i) => {
    const row: ChartRow = { date };
    for (const [key, values] of cols) row[key] = values[i];
    return row;
  });
}

/**
 * Adds a trailing rolling mean column. The window looks back before the first row so the
 * first days of the chart already have a full average.
 */
export function addRolling(data: HealthData, rows: ChartRow[], metric: string, outKey: string, window = 7): ChartRow[] {
  if (!rows.length) return rows;
  const before = dateRange(addDays(rows[0].date, -(window - 1)), addDays(rows[0].date, -1));
  const values = data.dense(metric, [...before, ...rows.map((r) => r.date)]);
  const rolled = rollingMean(values, window, Math.ceil(window / 2)).slice(before.length);
  return rows.map((r, i) => ({ ...r, [outKey]: rolled[i] }));
}

/** Weekly aggregation of a metric: sum or mean per ISO week. */
export function weeklyRows(data: HealthData, from: string, to: string, metric: string, agg: 'sum' | 'avg', key = 'value'): ChartRow[] {
  const buckets = new Map<string, number[]>();
  for (const d of dateRange(weekStart(from), to)) if (!buckets.has(weekStart(d))) buckets.set(weekStart(d), []);
  for (const p of data.series(metric, weekStart(from), to)) buckets.get(weekStart(p.date))?.push(p.value);
  return [...buckets.entries()].map(([date, vals]) => ({
    date,
    [key]: vals.length ? (agg === 'sum' ? vals.reduce((a, b) => a + b, 0) : vals.reduce((a, b) => a + b, 0) / vals.length) : null,
  }));
}

export function rangeText(days: number): string {
  if (days === 7) return 'за 7 дней';
  if (days === 30) return 'за 30 дней';
  if (days === 90) return 'за 3 месяца';
  if (days === 365) return 'за год';
  return `за ${days} дн.`;
}
