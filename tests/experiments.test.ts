import { describe, expect, it } from 'vitest';
import { analyzeExperiment, compareSamples, experimentState, formatDiff, inlineLabel, summarize } from '../src/lib/analytics/experiments.ts';
import { HealthData } from '../src/lib/data/dataset.ts';
import { DEFAULT_PROFILE, type DailyTuple, type Experiment, type SleepNight } from '../src/lib/data/types.ts';
import { addDays, dateRange } from '../supabase/functions/_shared/time.ts';

const TODAY = '2026-10-26';
const START = addDays(TODAY, -13);

function night(date: string, asleepMin: number): SleepNight {
  const start = `${addDays(date, -1)}T23:00:00.000Z`;
  return {
    date,
    sleep_start: start,
    sleep_end: new Date(Date.parse(start) + asleepMin * 60_000).toISOString(),
    in_bed_start: start,
    in_bed_end: new Date(Date.parse(start) + (asleepMin + 20) * 60_000).toISOString(),
    asleep_min: asleepMin,
    in_bed_min: asleepMin + 20,
    deep_min: asleepMin * 0.15,
    core_min: asleepMin * 0.6,
    rem_min: asleepMin * 0.25,
    awake_min: 20,
    unspecified_min: null,
    nap_min: null,
    tz_offset_min: 0,
    source: 'Watch',
  };
}

/** Sleep is 7.5 h until the night after the first day of the rule, then 8 h; HRV does not change. */
function dataset(): HealthData {
  const sleep: SleepNight[] = [];
  const daily: DailyTuple[] = [];
  dateRange(addDays(TODAY, -40), TODAY).forEach((d, i) => {
    const noise = ((i * 7) % 5) - 2; // −2…2
    const ruleNight = d > START; // the night after a day of the rule is stored on the next date
    sleep.push(night(d, (ruleNight ? 480 : 450) + noise * 4));
    daily.push(['hrv', d, 60 + noise * 3, null, null]);
    daily.push(['steps', d, 9000 + noise * 300, null, null]);
  });
  // An outlier night after a day the rule was broken
  sleep[sleep.findIndex((n) => n.date === addDays(START, 6))] = night(addDays(START, 6), 300);
  const data = new HealthData({
    daily,
    sleep,
    workouts: [],
    sets: [],
    rings: [],
    food: [],
    journal: [],
    profile: { ...DEFAULT_PROFILE, timezone: 'UTC' },
  });
  Object.defineProperty(data, 'today', { value: TODAY });
  return data;
}

const experiment: Experiment = {
  id: 'e1',
  title: 'Без кофе после 14:00',
  hypothesis: null,
  template: 'no_late_coffee',
  start_date: START,
  end_date: addDays(START, 13),
  metrics: ['sleep_hours', 'hrv', 'steps'],
  skip_dates: [addDays(START, 5)],
  status: 'active',
  created_at: '2026-10-13T10:00:00Z',
};

describe('experiments', () => {
  const data = dataset();
  const a = analyzeExperiment(data, experiment);
  const by = new Map(a.results.map((r) => [r.metric, r]));

  it('compares the rule with the same number of days before it', () => {
    expect(a.state).toBe('running');
    expect(a.length).toBe(14);
    expect(a.day).toBe(14);
    expect(a.baseline).toEqual({ from: addDays(START, -14), to: addDays(START, -1) });
    expect(a.skipped).toBe(1);
  });

  it('shifts overnight metrics by a day and leaves out broken days', () => {
    const sleep = by.get('sleep_hours')!;
    // 14 baseline nights; 13 rule days minus the skipped one (the last night is not in yet)
    expect(sleep.before.n).toBe(14);
    expect(sleep.during.n).toBe(12);
    // +30 min ± the day-to-day noise; the skipped 5-hour night would pull it far lower
    expect(sleep.diff! * 60).toBeGreaterThan(25);
    expect(sleep.diff! * 60).toBeLessThan(35);
    expect(sleep.verdict).toBe('better');
    expect(sleep.ci![0]).toBeGreaterThan(0);
    expect(sleep.p!).toBeLessThan(0.01);
  });

  it('finds no difference where there is none', () => {
    expect(by.get('hrv')!.verdict).toBe('none');
    expect(by.get('steps')!.during.n).toBe(13);
  });

  it('needs a few days in each phase', () => {
    expect(compareSamples([1, 2, 3], [4, 5, 6, 7], 'up').verdict).toBe('insufficient');
  });

  it('gives the same interval every time', () => {
    const x = compareSamples([1, 2, 3, 4, 5], [3, 4, 5, 6, 7], 'up', 42);
    expect(compareSamples([1, 2, 3, 4, 5], [3, 4, 5, 6, 7], 'up', 42).ci).toEqual(x.ci);
  });

  it('describes the result in words', () => {
    expect(summarize(a)).toMatch(/^Лучше: сон \+(2[5-9]|3\d) мин\. Без заметной разницы: вариабельность пульса \(HRV\), шаги\.$/);
    expect(formatDiff('bedtime', -0.5)).toBe('−30 мин');
    expect(inlineLabel('sleep_rem')).toBe('REM-сон');
  });

  it('knows planned, running and finished experiments', () => {
    expect(experimentState({ ...experiment, start_date: addDays(TODAY, 1), end_date: addDays(TODAY, 14) }, TODAY)).toBe('planned');
    expect(experimentState({ ...experiment, end_date: addDays(TODAY, -1) }, TODAY)).toBe('done');
    expect(experimentState({ ...experiment, status: 'finished' }, TODAY)).toBe('done');
  });
});
