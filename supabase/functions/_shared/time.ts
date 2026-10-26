// Date/time helpers shared by the web app, CLI scripts and Edge Functions.
// Health data is bucketed by the *local* calendar day the sample was recorded in,
// so we keep "YYYY-MM-DD" strings as the canonical day key everywhere.

export const DAY_MS = 86_400_000;

export interface ParsedTs {
  /** UTC epoch milliseconds */
  ms: number;
  /** Local calendar date at the time of recording, "YYYY-MM-DD" */
  date: string;
  /** Offset from UTC in minutes at the time of recording (e.g. +180 for MSK) */
  offsetMin: number;
}

const FALLBACK_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/;

function d2(s: string, i: number): number {
  return (s.charCodeAt(i) - 48) * 10 + (s.charCodeAt(i + 1) - 48);
}

/**
 * Parses Apple Health / Health Auto Export timestamps: "2026-10-01 08:00:00 +0300".
 * Also accepts ISO strings ("2026-10-01T08:00:00Z", "2026-10-01T08:00:00+03:00") and bare dates.
 * When no offset is present, `fallbackOffsetMin` is used (defaults to UTC).
 */
export function parseTs(s: string, fallbackOffsetMin = 0): ParsedTs | null {
  // Fast path for the canonical HealthKit format (25 chars)
  if (
    s.length === 25 &&
    s.charCodeAt(4) === 45 &&
    s.charCodeAt(10) === 32 &&
    s.charCodeAt(19) === 32
  ) {
    const y = d2(s, 0) * 100 + d2(s, 2);
    const mo = d2(s, 5);
    const d = d2(s, 8);
    const h = d2(s, 11);
    const mi = d2(s, 14);
    const se = d2(s, 17);
    const sign = s.charCodeAt(20) === 45 ? -1 : 1;
    const offsetMin = sign * (d2(s, 21) * 60 + d2(s, 23));
    const ms = Date.UTC(y, mo - 1, d, h, mi, se) - offsetMin * 60_000;
    if (Number.isNaN(ms)) return null;
    return { ms, date: s.slice(0, 10), offsetMin };
  }
  const m = FALLBACK_RE.exec(s.trim());
  if (!m) return null;
  const [, y, mo, d, h = '00', mi = '00', se = '00', tz] = m;
  let offsetMin = fallbackOffsetMin;
  if (tz === 'Z') offsetMin = 0;
  else if (tz) {
    const digits = tz.slice(1).replace(':', '');
    offsetMin = (tz[0] === '-' ? -1 : 1) * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4)));
  }
  const ms = Date.UTC(+y, +mo - 1, +d, +h, +mi, +se) - offsetMin * 60_000;
  if (Number.isNaN(ms)) return null;
  return { ms, date: localDateFromMs(ms, offsetMin), offsetMin };
}

/** Local "YYYY-MM-DD" for an instant given a fixed UTC offset. */
export function localDateFromMs(ms: number, offsetMin: number): string {
  return new Date(ms + offsetMin * 60_000).toISOString().slice(0, 10);
}

/** Minutes since local midnight for an instant given a fixed UTC offset. */
export function localMinutesOfDay(ms: number, offsetMin: number): number {
  const local = new Date(ms + offsetMin * 60_000);
  return local.getUTCHours() * 60 + local.getUTCMinutes() + local.getUTCSeconds() / 60;
}

export function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

// ---------- IANA time zone helpers (no dependencies) ----------

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function dtf(tz: string): Intl.DateTimeFormat {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    dtfCache.set(tz, f);
  }
  return f;
}

/** UTC offset (minutes) of an IANA time zone at a given instant. */
export function tzOffsetMin(ms: number, tz: string): number {
  const parts: Record<string, string> = {};
  for (const p of dtf(tz).formatToParts(new Date(ms))) parts[p.type] = p.value;
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
}

export function isValidTimeZone(tz: string): boolean {
  try {
    dtf(tz);
    return true;
  } catch {
    return false;
  }
}

/** Converts a naive local timestamp "YYYY-MM-DD HH:MM[:SS]" in `tz` to a UTC instant. */
export function zonedLocalToUtc(local: string, tz: string): ParsedTs | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(local.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, se = '00'] = m;
  const guess = Date.UTC(+y, +mo - 1, +d, +h, +mi, +se);
  const off1 = tzOffsetMin(guess, tz);
  let ms = guess - off1 * 60_000;
  const off2 = tzOffsetMin(ms, tz);
  if (off2 !== off1) ms = guess - off2 * 60_000;
  return { ms, date: `${y}-${mo}-${d}`, offsetMin: off2 };
}

// ---------- Day-key arithmetic ("YYYY-MM-DD") ----------

export function dayNum(date: string): number {
  return Math.floor(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / DAY_MS);
}

export function dayStr(n: number): string {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return dayStr(dayNum(date) + days);
}

export function daysBetween(from: string, to: string): number {
  return dayNum(to) - dayNum(from);
}

/** ISO weekday: 1 = Monday … 7 = Sunday */
export function isoWeekday(date: string): number {
  const wd = new Date(dayNum(date) * DAY_MS).getUTCDay();
  return wd === 0 ? 7 : wd;
}

/** Monday of the week containing `date`. */
export function weekStart(date: string): string {
  return addDays(date, 1 - isoWeekday(date));
}

export function monthKey(date: string): string {
  return date.slice(0, 7);
}

/** Today's date key in the given time zone (defaults to the runtime's zone). */
export function todayKey(tz?: string): string {
  const now = Date.now();
  if (!tz) return localDateFromMs(now, -new Date().getTimezoneOffset());
  return localDateFromMs(now, tzOffsetMin(now, tz));
}

export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let n = dayNum(from), end = dayNum(to); n <= end; n++) out.push(dayStr(n));
  return out;
}
