// Russian-locale formatting helpers.

import { dayNum } from '@shared/time.ts';

const nfCache = new Map<number, Intl.NumberFormat>();
function nf(decimals: number): Intl.NumberFormat {
  let f = nfCache.get(decimals);
  if (!f) {
    f = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: decimals, minimumFractionDigits: 0 });
    nfCache.set(decimals, f);
  }
  return f;
}

export const DASH = '—';
const MINUS = '−';

export function fmt(value: number | null | undefined, decimals = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  return nf(decimals).format(value).replace('-', MINUS);
}

export function fmtSigned(value: number | null | undefined, decimals = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  const s = nf(decimals).format(Math.abs(value));
  if (s === nf(decimals).format(0)) return s;
  return (value > 0 ? '+' : MINUS) + s;
}

/** value already in percent */
export function fmtPct(value: number | null | undefined, decimals = 0): string {
  return value === null || value === undefined ? DASH : `${fmt(value, decimals)} %`;
}

export function fmtCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  const a = Math.abs(value);
  if (a >= 1e6) return `${fmt(value / 1e6, 1)} млн`;
  if (a >= 1e4) return `${fmt(value / 1e3, 0)} тыс.`;
  if (a >= 1e3) return `${fmt(value / 1e3, 1)} тыс.`;
  return fmt(value, a < 10 ? 1 : 0);
}

export function fmtDuration(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return DASH;
  const total = Math.round(Math.abs(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  const sign = minutes < 0 ? MINUS : '';
  if (h === 0) return `${sign}${m} мин`;
  return m ? `${sign}${h} ч ${m} мин` : `${sign}${h} ч`;
}

export function fmtHours(hours: number | null | undefined): string {
  return hours === null || hours === undefined ? DASH : fmtDuration(hours * 60);
}

/** Minutes since midnight → "23:45" */
export function fmtClock(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return DASH;
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Hours relative to midnight (−0.5 → "23:30") */
export function fmtClockHours(hours: number | null | undefined): string {
  return hours === null || hours === undefined ? DASH : fmtClock(hours * 60);
}

const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const MONTHS_LONG = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const MONTHS_NOMINATIVE = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const WEEKDAYS_SHORT = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

export function fmtDate(date: string | null | undefined, style: 'short' | 'long' | 'weekday' | 'month' | 'axis' = 'short'): string {
  if (!date) return DASH;
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7)) - 1;
  const d = Number(date.slice(8, 10));
  switch (style) {
    case 'long':
      return `${d} ${MONTHS_LONG[m]} ${y}`;
    case 'weekday':
      return `${WEEKDAYS_SHORT[new Date(Date.UTC(y, m, d)).getUTCDay()]}, ${d} ${MONTHS_SHORT[m]}`;
    case 'month':
      return `${MONTHS_NOMINATIVE[m]} ${y}`;
    case 'axis':
      return `${d}.${String(m + 1).padStart(2, '0')}`;
    default:
      return `${d} ${MONTHS_SHORT[m]}`;
  }
}

export function fmtMonthShort(date: string): string {
  return `${MONTHS_SHORT[Number(date.slice(5, 7)) - 1]} ${date.slice(2, 4)}`;
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const d = new Date(iso);
  return d.toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

export function fmtRelativeDay(date: string, today: string): string {
  const diff = dayNum(today) - dayNum(date);
  if (diff === 0) return 'сегодня';
  if (diff === 1) return 'вчера';
  if (diff > 1 && diff < 7) return `${diff} ${plural(diff, 'день', 'дня', 'дней')} назад`;
  return fmtDate(date, diff > 300 ? 'long' : 'short');
}

export function fmtKg(v: number | null | undefined, decimals = 1): string {
  return v === null || v === undefined ? DASH : `${fmt(v, decimals)} кг`;
}
