import { addDays, dayNum } from '@shared/time.ts';

export type PeriodKey = '7d' | '30d' | '90d' | '1y' | 'all';

export const PERIODS: { key: PeriodKey; label: string; short: string; days: number | null }[] = [
  { key: '7d', label: '7 дней', short: '7д', days: 7 },
  { key: '30d', label: '30 дней', short: '30д', days: 30 },
  { key: '90d', label: '3 месяца', short: '3м', days: 90 },
  { key: '1y', label: 'Год', short: '1г', days: 365 },
  { key: 'all', label: 'Всё время', short: 'Всё', days: null },
];

export interface DateRange {
  from: string;
  to: string;
  days: number;
}

export function periodRange(key: PeriodKey, today: string, firstDate: string | null): DateRange {
  const p = PERIODS.find((x) => x.key === key) ?? PERIODS[1];
  const from = p.days ? addDays(today, -(p.days - 1)) : (firstDate ?? addDays(today, -364));
  return { from, to: today, days: dayNum(today) - dayNum(from) + 1 };
}

/** The range of the same length immediately before `r`. */
export function previousRange(r: DateRange): DateRange {
  return { from: addDays(r.from, -r.days), to: addDays(r.from, -1), days: r.days };
}

export function lastDays(today: string, days: number): DateRange {
  return { from: addDays(today, -(days - 1)), to: today, days };
}
