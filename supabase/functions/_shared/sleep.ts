// Builds one row per night from raw sleep-stage segments (HealthKit SleepAnalysis samples or
// unaggregated Health Auto Export sleep data).

import { mergeIntervals, coveredLength } from './aggregate.ts';
import { localDateFromMs, toIso } from './time.ts';
import type { SleepNightRow } from './types.ts';

export type SleepStage = 'in_bed' | 'unspecified' | 'awake' | 'core' | 'deep' | 'rem';

export interface SleepSegment {
  startMs: number;
  endMs: number;
  stage: SleepStage;
  source: string;
  offsetMin: number;
}

const HK_STAGE: Record<string, SleepStage> = {
  HKCategoryValueSleepAnalysisInBed: 'in_bed',
  HKCategoryValueSleepAnalysisAsleep: 'unspecified',
  HKCategoryValueSleepAnalysisAsleepUnspecified: 'unspecified',
  HKCategoryValueSleepAnalysisAwake: 'awake',
  HKCategoryValueSleepAnalysisAsleepCore: 'core',
  HKCategoryValueSleepAnalysisAsleepDeep: 'deep',
  HKCategoryValueSleepAnalysisAsleepREM: 'rem',
};

export function stageFromHk(value: string | undefined): SleepStage | null {
  if (!value) return null;
  if (value in HK_STAGE) return HK_STAGE[value];
  // Some exports contain numeric category values: 0 inBed, 1 asleep, 2 awake, 3 core, 4 deep, 5 REM
  const n = Number(value);
  return (['in_bed', 'unspecified', 'awake', 'core', 'deep', 'rem'] as SleepStage[])[n] ?? null;
}

const LABEL_STAGE: Record<string, SleepStage> = {
  inbed: 'in_bed',
  впостели: 'in_bed',
  вкровати: 'in_bed',
  core: 'core',
  light: 'core',
  asleepcore: 'core',
  базовый: 'core',
  основной: 'core',
  deep: 'deep',
  asleepdeep: 'deep',
  глубокий: 'deep',
  rem: 'rem',
  asleeprem: 'rem',
  быстрый: 'rem',
  awake: 'awake',
  бодрствование: 'awake',
  asleep: 'unspecified',
  unspecified: 'unspecified',
  asleepunspecified: 'unspecified',
  всостояниисна: 'unspecified',
  сон: 'unspecified',
  неуказано: 'unspecified',
};

/**
 * Stage names of Health Auto Export ("Core", "In Bed", "Asleep"…) and of iOS Shortcuts, which
 * prints them in the phone's language ("Базовый", "В постели", "В состоянии сна"…).
 */
export function stageFromLabel(value: string | undefined): SleepStage | null {
  if (!value) return null;
  const v = value.toLowerCase().replace(/[\s\u00a0().-]+/g, '');
  return LABEL_STAGE[v] ?? stageFromHk(value);
}

const ASLEEP: ReadonlySet<SleepStage> = new Set(['unspecified', 'core', 'deep', 'rem']);
const SESSION_GAP_MS = 2 * 3600_000;
const HOUR = 3600_000;

interface Session {
  segs: SleepSegment[];
  start: number;
  end: number;
  asleepMin: number;
}

function minutesOfUnion(segs: SleepSegment[]): number {
  return (
    mergeIntervals(segs.map((s) => [s.startMs, s.endMs] as [number, number])).reduce((acc, [s, e]) => acc + (e - s), 0) / 60_000
  );
}

/**
 * Night date = local date of (session midpoint + 6h). A 23:00→07:00 night and a 14:00 nap both
 * land on the calendar day they belong to; an evening nap after ~18:00 counts towards the next night.
 */
function nightDate(session: Session): string {
  const mid = (session.start + session.end) / 2;
  return localDateFromMs(mid + 6 * HOUR, session.segs[0].offsetMin);
}

function buildSessions(segs: SleepSegment[]): Session[] {
  const sorted = segs.slice().sort((a, b) => a.startMs - b.startMs);
  const sessions: Session[] = [];
  let cur: Session | null = null;
  for (const s of sorted) {
    if (!cur || s.startMs - cur.end > SESSION_GAP_MS) {
      cur = { segs: [], start: s.startMs, end: s.endMs, asleepMin: 0 };
      sessions.push(cur);
    }
    cur.segs.push(s);
    cur.end = Math.max(cur.end, s.endMs);
  }
  for (const se of sessions) se.asleepMin = minutesOfUnion(se.segs.filter((x) => ASLEEP.has(x.stage)));
  return sessions.filter((s) => s.asleepMin > 0);
}

export function buildSleepNights(segments: SleepSegment[]): SleepNightRow[] {
  const valid = segments.filter((s) => s.endMs > s.startMs);
  const inBed = valid.filter((s) => s.stage === 'in_bed');
  const stageSegs = valid.filter((s) => s.stage !== 'in_bed');

  // Sessions per source, then pick the best source for every night.
  const bySource = new Map<string, SleepSegment[]>();
  for (const s of stageSegs) {
    let arr = bySource.get(s.source);
    if (!arr) bySource.set(s.source, (arr = []));
    arr.push(s);
  }
  const nights = new Map<string, { source: string; sessions: Session[]; asleep: number }[]>();
  for (const [source, segs] of bySource) {
    const perDate = new Map<string, Session[]>();
    for (const se of buildSessions(segs)) {
      const d = nightDate(se);
      let arr = perDate.get(d);
      if (!arr) perDate.set(d, (arr = []));
      arr.push(se);
    }
    for (const [d, sessions] of perDate) {
      let arr = nights.get(d);
      if (!arr) nights.set(d, (arr = []));
      arr.push({ source, sessions, asleep: sessions.reduce((a, s) => a + s.asleepMin, 0) });
    }
  }

  // In-bed-only sources (e.g. iPhone bedtime schedule without a watch) still produce a night.
  const inBedSessions = buildSessions(inBed.map((s) => ({ ...s, stage: 'unspecified' as SleepStage })));
  for (const se of inBedSessions) {
    const d = nightDate(se);
    if (!nights.has(d)) nights.set(d, [{ source: se.segs[0].source, sessions: [], asleep: 0 }]);
  }
  const mergedInBed = mergeIntervals(inBed.map((s) => [s.startMs, s.endMs] as [number, number]));

  const rows: SleepNightRow[] = [];
  for (const [date, candidates] of nights) {
    const best = candidates.reduce((a, b) => (b.asleep > a.asleep ? b : a));
    if (best.sessions.length === 0) {
      // Only in-bed data for this night
      const se = inBedSessions.find((s) => nightDate(s) === date);
      if (!se) continue;
      const min = (se.end - se.start) / 60_000;
      rows.push({
        date,
        sleep_start: null,
        sleep_end: null,
        in_bed_start: toIso(se.start),
        in_bed_end: toIso(se.end),
        asleep_min: 0,
        in_bed_min: round1(min),
        deep_min: null,
        core_min: null,
        rem_min: null,
        awake_min: null,
        unspecified_min: null,
        nap_min: null,
        tz_offset_min: se.segs[0].offsetMin,
        source: se.segs[0].source,
      });
      continue;
    }
    const main = best.sessions.reduce((a, b) => (b.asleepMin > a.asleepMin ? b : a));
    const naps = best.sessions.filter((s) => s !== main).reduce((a, s) => a + s.asleepMin, 0);
    const stageMin = (st: SleepStage) => minutesOfUnion(main.segs.filter((s) => s.stage === st));
    const asleepSegs = main.segs.filter((s) => ASLEEP.has(s.stage));
    const sleepStart = Math.min(...asleepSegs.map((s) => s.startMs));
    const sleepEnd = Math.max(...asleepSegs.map((s) => s.endMs));

    // In bed: union of in-bed samples overlapping the session (±1h), else the session span.
    const winStart = main.start - HOUR;
    const winEnd = main.end + HOUR;
    const bedOverlap = mergedInBed.filter(([s, e]) => e > winStart && s < winEnd);
    let inBedStart = main.start;
    let inBedEnd = main.end;
    let inBedMin = (main.end - main.start) / 60_000;
    if (bedOverlap.length) {
      inBedStart = Math.min(main.start, bedOverlap[0][0]);
      inBedEnd = Math.max(main.end, bedOverlap[bedOverlap.length - 1][1]);
      const bedSpan = bedOverlap.reduce((a, [s, e]) => a + (e - s), 0) / 60_000;
      // the session itself may extend beyond the recorded in-bed window
      const outside = (main.end - main.start - coveredLength(bedOverlap, main.start, main.end)) / 60_000;
      inBedMin = bedSpan + Math.max(0, outside);
    }
    const deep = stageMin('deep');
    const core = stageMin('core');
    const rem = stageMin('rem');
    const unspecified = stageMin('unspecified');
    const hasStages = deep + core + rem > 0;
    rows.push({
      date,
      sleep_start: toIso(sleepStart),
      sleep_end: toIso(sleepEnd),
      in_bed_start: toIso(inBedStart),
      in_bed_end: toIso(inBedEnd),
      asleep_min: round1(main.asleepMin),
      in_bed_min: round1(inBedMin),
      deep_min: hasStages ? round1(deep) : null,
      core_min: hasStages ? round1(core) : null,
      rem_min: hasStages ? round1(rem) : null,
      awake_min: round1(stageMin('awake')),
      unspecified_min: unspecified > 0 ? round1(unspecified) : null,
      nap_min: naps > 0 ? round1(naps) : null,
      tz_offset_min: main.segs[0].offsetMin,
      source: best.source,
    });
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}
