import { describe, expect, it } from 'vitest';
import { exerciseProgress, lowess, progressChange, progressRows, progressState, type Session } from '../src/lib/analytics/training.ts';
import { addDays } from '../supabase/functions/_shared/time.ts';

const START = '2026-06-01';

function session(day: number, e1rm: number, extra: Partial<Session> = {}): Session {
  return {
    date: addDays(START, day),
    workoutId: `w${day}-${e1rm}`,
    sets: [],
    bestE1rm: e1rm,
    topWeight: Math.round(e1rm * 0.75),
    topReps: 10,
    volume: e1rm * 30,
    workSets: 3,
    ...extra,
  };
}

describe('lowess', () => {
  it('reproduces a straight line without lag', () => {
    const xs = [0, 3, 7, 10, 14, 17, 21];
    const fit = lowess(
      xs,
      xs.map((x) => 50 + 0.2 * x),
      28,
    );
    fit.forEach((f, i) => expect(f).toBeCloseTo(50 + 0.2 * xs[i], 6));
  });

  it('is not pulled down by a single deload day', () => {
    const xs = [0, 3, 7, 10, 14, 17, 21, 24];
    const ys = [60, 60.5, 61, 61.5, 40, 62.5, 63, 63.5];
    const fit = lowess(xs, ys, 28);
    expect(fit[4]).toBeGreaterThan(61);
  });
});

describe('exercise progress', () => {
  const sessions = [0, 4, 7, 11, 14, 18, 21].map((d, i) => session(d, 50 + i));

  it('keeps one point per day and marks new bests from the third session', () => {
    const points = exerciseProgress([...sessions, session(21, 52, { workoutId: 'second' })]);
    expect(points).toHaveLength(7);
    expect(points.at(-1)!.value).toBe(56);
    expect(points.map((p) => p.pr)).toEqual([false, false, true, true, true, true, true]);
    // a repeat of the best is not a record
    const flat = exerciseProgress([session(0, 50), session(3, 50), session(7, 50), session(10, 50.1)]);
    expect(flat.some((p) => p.pr)).toBe(false);
  });

  it('switches between 1RM, top weight and volume', () => {
    expect(exerciseProgress(sessions, 'weight')[0].value).toBe(38);
    expect(exerciseProgress(sessions, 'volume')[0].value).toBe(1500);
    expect(exerciseProgress([session(0, 50, { volume: 0 })], 'volume')).toEqual([]);
  });

  it('measures the change of the trend over a window', () => {
    const points = exerciseProgress(sessions);
    const change = progressChange(points, addDays(START, 7), addDays(START, 21))!;
    // starts from the level coming into the window (day 4), ends at the last session
    expect(change.start).toBeCloseTo(51, 0);
    expect(change.end).toBeCloseTo(56, 0);
    expect(change.pct).toBeGreaterThan(8);
    expect(change.pct).toBeLessThan(11);
    expect(change.records).toBe(5);
    expect(progressChange(points, addDays(START, 21), addDays(START, 30))).toBeNull();
  });

  it('builds time-proportional rows with the trend broken across long breaks', () => {
    const points = exerciseProgress([session(0, 50), session(10, 52), session(80, 55)]);
    const rows = progressRows(points, START, addDays(START, 80));
    expect(rows).toHaveLength(81);
    expect(rows[0].value).toBe(50);
    expect(rows[5].value).toBeNull();
    // between two sessions 10 days apart the trend is interpolated…
    expect(rows[5].trend).toBeCloseTo((rows[0].trend! + rows[10].trend!) / 2, 6);
    // …but not across a 70-day break
    expect(rows[40].trend).toBeNull();
    expect(rows[80].trend).not.toBeNull();
  });

  it('labels the state consistently with the change shown', () => {
    const change = (pct: number) => ({ start: 100, end: 100 + pct, abs: pct, pct, records: 0 });
    expect(progressState({ plateau: true }, change(-5))).toBe('declining');
    expect(progressState({ plateau: false }, change(3))).toBe('growing');
    expect(progressState({ plateau: true }, change(0.5))).toBe('plateau');
    expect(progressState({ plateau: false }, null)).toBe('stable');
  });
});
