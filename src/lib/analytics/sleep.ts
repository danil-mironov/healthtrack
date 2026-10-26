import { addDays, isoWeekday, localMinutesOfDay } from '@shared/time.ts';
import type { HealthData } from '../data/dataset.ts';
import type { SleepNight } from '../data/types.ts';
import { circularStats, clamp, mean } from './stats.ts';

export interface SleepSummary {
  nights: SleepNight[];
  avgAsleepMin: number | null;
  avgInBedMin: number | null;
  efficiency: number | null;
  /** Local clock minutes (0–1439). */
  avgBedtime: number | null;
  avgWake: number | null;
  bedtimeSdMin: number | null;
  wakeSdMin: number | null;
  /** Shortfall vs goal over the last 14 nights, minutes. */
  debt14Min: number | null;
  goalHitRate: number | null;
  stagePct: { deep: number; core: number; rem: number; awake: number } | null;
  /** Weekend vs weekday sleep midpoint difference, minutes. */
  socialJetlagMin: number | null;
  avgScore: number | null;
}

export function bedtimeMinutes(n: SleepNight): number | null {
  return n.sleep_start ? localMinutesOfDay(Date.parse(n.sleep_start), n.tz_offset_min ?? 0) : null;
}

export function wakeMinutes(n: SleepNight): number | null {
  return n.sleep_end ? localMinutesOfDay(Date.parse(n.sleep_end), n.tz_offset_min ?? 0) : null;
}

function midpointMinutes(n: SleepNight): number | null {
  if (!n.sleep_start || !n.sleep_end) return null;
  const mid = (Date.parse(n.sleep_start) + Date.parse(n.sleep_end)) / 2;
  return localMinutesOfDay(mid, n.tz_offset_min ?? 0);
}

/** Signed circular difference a - b in minutes (−720…720). */
function clockDiff(a: number, b: number): number {
  return ((a - b + 720 + 1440) % 1440) - 720;
}

/**
 * Night score 0–100: duration vs goal (50), efficiency (15), deep+REM share (20),
 * bedtime regularity vs the typical bedtime (15). Without stage data the weights shift.
 */
export function sleepScore(n: SleepNight, goalHours: number, typicalBedtime: number | null): number | null {
  if (n.asleep_min <= 0) return null;
  const duration = clamp(n.asleep_min / (goalHours * 60), 0, 1);
  const eff = n.in_bed_min ? clamp((n.asleep_min / n.in_bed_min - 0.75) / 0.2, 0, 1) : null;
  const restorative =
    n.deep_min !== null && n.rem_min !== null ? clamp(((n.deep_min + n.rem_min) / n.asleep_min - 0.25) / 0.2, 0, 1) : null;
  const bt = bedtimeMinutes(n);
  const timing = bt !== null && typicalBedtime !== null ? clamp(1 - Math.abs(clockDiff(bt, typicalBedtime)) / 90, 0, 1) : null;
  const parts: [number, number | null][] = [
    [50, duration],
    [15, eff],
    [20, restorative],
    [15, timing],
  ];
  const present = parts.filter(([, v]) => v !== null) as [number, number][];
  const weight = present.reduce((a, [w]) => a + w, 0);
  return Math.round((present.reduce((a, [w, v]) => a + w * v, 0) / weight) * 100);
}

export function summarizeSleep(data: HealthData, from: string, to: string): SleepSummary {
  const nights = data.sleep.filter((n) => n.date >= from && n.date <= to && n.asleep_min > 0);
  const goal = data.profile.goal_sleep_hours;
  const asleep = nights.map((n) => n.asleep_min);
  const withBed = nights.filter((n) => n.in_bed_min);
  const bed = circularStats(nights.map(bedtimeMinutes).filter((x): x is number => x !== null));
  const wake = circularStats(nights.map(wakeMinutes).filter((x): x is number => x !== null));

  const last14 = data.sleep.filter((n) => n.date > addDays(to, -14) && n.date <= to && n.asleep_min > 0);
  const debt = last14.length ? last14.reduce((a, n) => a + Math.max(0, goal * 60 - n.asleep_min), 0) : null;

  const staged = nights.filter((n) => n.deep_min !== null && n.rem_min !== null && n.core_min !== null);
  let stagePct: SleepSummary['stagePct'] = null;
  if (staged.length) {
    const tot = staged.reduce((a, n) => a + n.asleep_min + (n.awake_min ?? 0), 0);
    stagePct = {
      deep: (staged.reduce((a, n) => a + (n.deep_min ?? 0), 0) / tot) * 100,
      core: (staged.reduce((a, n) => a + (n.core_min ?? 0), 0) / tot) * 100,
      rem: (staged.reduce((a, n) => a + (n.rem_min ?? 0), 0) / tot) * 100,
      awake: (staged.reduce((a, n) => a + (n.awake_min ?? 0), 0) / tot) * 100,
    };
  }

  // Social jetlag: nights before a free day (Sat, Sun mornings) vs the rest
  const weekend = circularStats(nights.filter((n) => isoWeekday(n.date) >= 6).map(midpointMinutes).filter((x): x is number => x !== null));
  const weekday = circularStats(nights.filter((n) => isoWeekday(n.date) < 6).map(midpointMinutes).filter((x): x is number => x !== null));

  const scores = nights.map((n) => sleepScore(n, goal, bed?.mean ?? null)).filter((x): x is number => x !== null);
  return {
    nights,
    avgAsleepMin: mean(asleep),
    avgInBedMin: mean(withBed.map((n) => n.in_bed_min!)),
    efficiency: withBed.length ? (withBed.reduce((a, n) => a + n.asleep_min, 0) / withBed.reduce((a, n) => a + n.in_bed_min!, 0)) * 100 : null,
    avgBedtime: bed?.mean ?? null,
    avgWake: wake?.mean ?? null,
    bedtimeSdMin: nights.length >= 4 ? (bed?.sd ?? null) : null,
    wakeSdMin: nights.length >= 4 ? (wake?.sd ?? null) : null,
    debt14Min: debt,
    goalHitRate: nights.length ? nights.filter((n) => n.asleep_min >= goal * 60 - 15).length / nights.length : null,
    stagePct,
    socialJetlagMin: weekend && weekday && nights.length >= 10 ? Math.abs(clockDiff(weekend.mean, weekday.mean)) : null,
    avgScore: mean(scores),
  };
}

/** Reference ranges for adults (share of time in bed asleep), %. */
export const STAGE_NORMS = {
  deep: [10, 20],
  core: [45, 60],
  rem: [18, 25],
  awake: [0, 10],
} as const;
