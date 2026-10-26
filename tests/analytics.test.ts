import { describe, expect, it } from 'vitest';
import { addDays, dateRange } from '../supabase/functions/_shared/time.ts';
import { readiness, vo2maxLevel } from '../src/lib/analytics/heart.ts';
import { movementOf, muscleOf } from '../src/lib/analytics/muscles.ts';
import { evaluateNorms, isDeviation, zoneOf } from '../src/lib/analytics/norms.ts';
import { lastDays } from '../src/lib/analytics/period.ts';
import { adaptiveTdee, calorieFloor, summarizeNutrition } from '../src/lib/analytics/nutrition.ts';
import { sleepScore, summarizeSleep } from '../src/lib/analytics/sleep.ts';
import { circularStats, ema, linearRegression, pearson, rollingMean } from '../src/lib/analytics/stats.ts';
import { exerciseSummaries, personalRecords } from '../src/lib/analytics/training.ts';
import { analyzeWeight } from '../src/lib/analytics/weight.ts';
import { HealthData } from '../src/lib/data/dataset.ts';
import { DEFAULT_PROFILE, type DailyTuple, type RawDataset, type SleepNight } from '../src/lib/data/types.ts';
import { generateInsights } from '../src/lib/insights/engine.ts';
import { mergeWorkout } from '../src/lib/store/merge.ts';
import { dayNum } from '../supabase/functions/_shared/time.ts';

const TODAY = '2026-10-26';

function dataset(partial: Partial<RawDataset>): HealthData {
  const d = new HealthData({
    daily: [],
    sleep: [],
    workouts: [],
    sets: [],
    rings: [],
    food: [],
    journal: [],
    profile: { ...DEFAULT_PROFILE, timezone: 'UTC', birth_date: '1996-01-01', sex: 'male', height_cm: 180 },
    ...partial,
  });
  // pin "today" for deterministic tests
  Object.defineProperty(d, 'today', { value: TODAY });
  return d;
}

function night(date: string, asleepMin: number, bedtimeUtc = '23:00', extra: Partial<SleepNight> = {}): SleepNight {
  const start = `${addDays(date, -1)}T${bedtimeUtc}:00.000Z`;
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
    ...extra,
  };
}

describe('stats', () => {
  it('fits a line and correlates', () => {
    const reg = linearRegression([0, 1, 2, 3], [1, 3, 5, 7])!;
    expect(reg.slope).toBeCloseTo(2);
    expect(reg.intercept).toBeCloseTo(1);
    expect(reg.r2).toBeCloseTo(1);
    const c = pearson([1, 2, 3, 4, 5, 6], [2, 4, 6, 8, 10, 13])!;
    expect(c.r).toBeGreaterThan(0.99);
    expect(c.p).toBeLessThan(0.01);
  });

  it('smooths irregular series with a gap-aware EMA', () => {
    const pts = [
      { date: '2026-10-01', value: 80 },
      { date: '2026-10-02', value: 82 },
      { date: '2026-10-20', value: 78 },
    ];
    const out = ema(pts, 7, dayNum);
    expect(out[0].value).toBe(80);
    // one day later moves ~9 % of the way, 18 days later most of the way
    expect(out[1].value).toBeCloseTo(80 + 2 * (1 - Math.exp(-Math.LN2 / 7)), 5);
    expect(out[2].value).toBeLessThan(79);
  });

  it('rolls means over nulls', () => {
    expect(rollingMean([1, null, 3, 5], 2)).toEqual([1, 1, 3, 4]);
  });

  it('averages clock times across midnight', () => {
    const s = circularStats([23 * 60 + 30, 30])!; // 23:30 and 00:30
    expect(Math.round(s.mean)).toBe(0);
    expect(s.sd).toBeGreaterThan(25);
    expect(s.sd).toBeLessThan(35);
  });
});

describe('weight', () => {
  it('computes trend, weekly rate and goal projection', () => {
    const daily: DailyTuple[] = dateRange('2026-09-28', TODAY).map((d, i) => ['weight', d, 82 - i * 0.07, null, null]);
    const data = dataset({ daily, profile: { ...DEFAULT_PROFILE, timezone: 'UTC', goal_weight_kg: 78, height_cm: 180 } });
    const w = analyzeWeight(data);
    expect(w.weeklyRate!).toBeLessThan(-0.35);
    expect(w.weeklyRate!).toBeGreaterThan(-0.55);
    expect(w.projection).not.toBeNull();
    expect(w.projection!.date > TODAY).toBe(true);
    expect(w.bmi!).toBeGreaterThan(23);
  });
});

describe('sleep', () => {
  it('scores nights and summarises regularity and debt', () => {
    const nights = dateRange('2026-10-13', TODAY).map((d, i) => night(d, i % 2 ? 420 : 480, i % 3 ? '23:00' : '23:40'));
    const data = dataset({ sleep: nights });
    const s = summarizeSleep(data, '2026-10-13', TODAY);
    expect(s.avgAsleepMin).toBeGreaterThan(440);
    expect(s.debt14Min).toBeGreaterThan(0);
    expect(s.stagePct!.deep).toBeGreaterThan(10);
    expect(sleepScore(nights[0], 8, s.avgBedtime)).toBeGreaterThan(80);
    expect(sleepScore(night(TODAY, 240), 8, s.avgBedtime)).toBeLessThan(70);
  });
});

describe('readiness', () => {
  it('drops when HRV falls below baseline after short sleep', () => {
    const days = dateRange('2026-09-20', TODAY);
    const daily: DailyTuple[] = [
      ...days.map((d): DailyTuple => ['hrv', d, d === TODAY ? 40 : 70 + (dayNum(d) % 5), null, null]),
      ...days.map((d): DailyTuple => ['resting_hr', d, d === TODAY ? 62 : 54 + (dayNum(d) % 3), null, null]),
    ];
    const good = dataset({ daily: daily.filter((t) => t[1] !== TODAY), sleep: [night(addDays(TODAY, -1), 480)] });
    const bad = dataset({ daily, sleep: [night(TODAY, 300)] });
    const r = readiness(bad, TODAY)!;
    expect(r.score).toBeLessThan(40);
    expect(r.components.map((c) => c.key)).toEqual(expect.arrayContaining(['hrv', 'rhr', 'sleep']));
    expect(readiness(good, addDays(TODAY, -1))!.score).toBeGreaterThan(r.score);
  });

  it('classifies VO2max by age and sex', () => {
    expect(vo2maxLevel(41.2, 25, 'male').label).toBe('Ниже среднего');
    expect(vo2maxLevel(56, 22, 'male').level).toBe(3);
    expect(vo2maxLevel(31, 45, 'female').level).toBe(2);
  });
});

describe('nutrition', () => {
  it('estimates maintenance calories from intake and weight trend', () => {
    const days = dateRange('2026-09-29', TODAY);
    const daily: DailyTuple[] = [
      ...days.map((d): DailyTuple => ['calories_in', d, 2200, null, null]),
      // losing 0.5 kg/week → ~550 kcal/day deficit → TDEE ≈ 2750
      ...days.map((d, i): DailyTuple => ['weight', d, 85 - (i * 0.5) / 7, null, null]),
      ...days.map((d): DailyTuple => ['protein', d, 120, null, null]),
    ];
    const data = dataset({ daily });
    const t = adaptiveTdee(data, TODAY)!;
    expect(t.tdee).toBeGreaterThan(2600);
    expect(t.tdee).toBeLessThan(2900);
    expect(summarizeNutrition(data, '2026-10-13', TODAY).proteinPerKg).toBeCloseTo(120 / 83.5, 1);
  });

  it('never suggests eating below resting metabolism', () => {
    const data = dataset({});
    expect(calorieFloor(data, 80)).toBeGreaterThanOrEqual(1750);
    expect(calorieFloor(dataset({ profile: { ...DEFAULT_PROFILE, sex: 'female' } }), null)).toBe(1200);
  });
});

describe('training', () => {
  const workouts = ['2026-09-01', '2026-09-08', '2026-09-15', '2026-09-22', '2026-10-20'].map((d, i) => ({
    id: `w${i}`,
    start_at: `${d}T15:00:00.000Z`,
    end_at: `${d}T16:00:00.000Z`,
    local_start: `${d} 18:00:00`,
    tz_offset_min: 180,
    source: 'strong' as const,
    source_name: 'Strong',
    external_id: null,
    activity_type: 'strength',
    name: 'A',
    duration_min: 60,
    distance_km: null,
    active_kcal: null,
    avg_hr: null,
    min_hr: null,
    max_hr: null,
    avg_mets: null,
    elevation_m: null,
    indoor: true,
    hr_zones: null,
    metadata: {},
  }));
  const weights = [60, 62.5, 62.5, 65, 70];
  const sets = workouts.flatMap((w, i) => [
    { workout_id: w.id, performed_at: w.start_at, exercise: 'Bench Press (Barbell)', exercise_order: 1, set_order: 1, set_type: 'warmup' as const, weight_kg: 40, reps: 10, distance_km: null, seconds: null, rpe: null },
    { workout_id: w.id, performed_at: w.start_at, exercise: 'Bench Press (Barbell)', exercise_order: 1, set_order: 1, set_type: 'normal' as const, weight_kg: weights[i], reps: 5, distance_km: null, seconds: null, rpe: null },
  ]);
  const data = dataset({ workouts, sets });

  it('finds personal records after a few sessions', () => {
    const prs = personalRecords(data, '2026-10-01', TODAY);
    expect(prs).toHaveLength(1);
    expect(prs[0]).toMatchObject({ exercise: 'Bench Press (Barbell)', kind: 'e1rm', weight: 70, reps: 5 });
  });

  it('summarises exercises and ignores warm-ups for 1RM', () => {
    const [bench] = exerciseSummaries(data, '2026-09-01', TODAY);
    expect(bench.bestE1rm).toBeCloseTo(70 * (1 + 5 / 30));
    expect(bench.muscle).toBe('chest');
  });

  it('maps exercises to muscles and movement patterns', () => {
    expect(muscleOf('Seated Leg Curl (Machine)').primary).toBe('hamstrings');
    expect(muscleOf('Preacher Curl (Machine)').primary).toBe('biceps');
    expect(muscleOf('Triceps Dip (Assisted)').primary).toBe('triceps');
    expect(muscleOf('Hip Adductor (Machine)').primary).toBe('adductors');
    expect(muscleOf('Elliptical Machine').primary).toBe('cardio');
    expect(movementOf('Reverse Fly (Machine)')).toBe('pull');
    expect(movementOf('Lateral Raise (Machine)')).toBe('push');
    expect(movementOf('Seated Row (Cable)')).toBe('pull');
  });
});

describe('local workout merge', () => {
  it('merges the same session from different apps', () => {
    const map = new Map();
    let n = 0;
    const id = () => `id${n++}`;
    const base = { start_at: '2026-10-20T13:51:36.000Z', source: 'strong', activity_type: 'strength', name: '2', duration_min: 93 } as never;
    const a = mergeWorkout(map, base, id);
    const b = mergeWorkout(map, { start_at: '2026-10-20T13:52:00.000Z', source: 'hae', activity_type: 'functional_strength', active_kcal: 310, avg_hr: 120 } as never, id);
    const c = mergeWorkout(map, { start_at: '2026-10-20T13:52:30.000Z', source: 'apple_health', activity_type: 'walking' } as never, id);
    expect(b).toBe(a);
    expect(c).not.toBe(a);
    expect(map.get(a)).toMatchObject({ source: 'strong', activity_type: 'strength', active_kcal: 310, avg_hr: 120, name: '2' });
  });
});

describe('norms', () => {
  const daily: DailyTuple[] = [];
  for (const d of dateRange(addDays(TODAY, -119), TODAY)) {
    const recent = d > addDays(TODAY, -30);
    daily.push(['steps', d, 6000, null, null], ['resting_hr', d, 55, null, null], ['spo2', d, 97, null, null]);
    daily.push(['hrv', d, recent ? 40 : 60 + (dayNum(d) % 5) * 2, null, null]);
  }
  for (const d of dateRange(addDays(TODAY, -13), TODAY)) {
    daily.push(['weight', d, 80, null, null], ['body_fat', d, 23, null, null]);
    daily.push(['calories_in', d, 2400, null, null], ['protein', d, 80, null, null], ['fiber', d, 12, null, null], ['sodium', d, 300, null, null]);
    daily.push(['active_energy', d, 600, null, null], ['basal_energy', d, 1900, null, null]);
  }
  daily.push(['vo2max', addDays(TODAY, -5), 40, null, null]);
  const workouts = [1, 4, 8, 11, 15, 18, 22, 25, 29].map((ago, i) => {
    const d = addDays(TODAY, -ago);
    return {
      id: `n${i}`,
      start_at: `${d}T15:00:00.000Z`,
      end_at: `${d}T16:00:00.000Z`,
      local_start: `${d} 18:00:00`,
      tz_offset_min: 180,
      source: 'strong' as const,
      source_name: 'Strong',
      external_id: null,
      activity_type: 'strength',
      name: 'A',
      duration_min: 60,
      distance_km: null,
      active_kcal: null,
      avg_hr: null,
      min_hr: null,
      max_hr: null,
      avg_mets: null,
      elevation_m: null,
      indoor: true,
      hr_zones: null,
      metadata: {},
    };
  });
  const sleep = dateRange(addDays(TODAY, -20), TODAY).map((d) => night(d, 390));
  const data = dataset({ daily, sleep, workouts });
  const report = evaluateNorms(data, lastDays(TODAY, 30));
  const by = new Map(report.results.map((r) => [r.key, r]));

  it('picks zones by age and sex', () => {
    expect(report.age).toBe(30);
    expect(by.get('resting_hr')!.zone.label).toBe('Отличный');
    expect(by.get('spo2')!.zone.label).toBe('Норма');
    expect(by.get('steps')!.zone.label).toBe('Ниже нормы');
    expect(by.get('sleep_duration')!.zone.label).toBe('Ниже нормы');
    expect(by.get('vo2max')!.zone.label).toBe('Ниже среднего');
    expect(by.get('vo2max')!.reference).toContain('30–39');
    expect(by.get('body_fat')!.zone.label).toBe('Выше нормы');
    expect(by.get('strength_week')!.zone.label).toBe('Норма');
    expect(by.get('protein_per_kg')!.zone.label).toBe('Ниже нормы для тренировок');
    expect(by.get('fiber')!.zone.label).toBe('Очень мало');
  });

  it('compares HRV with the personal baseline', () => {
    const hrv = by.get('hrv')!;
    expect(hrv.zone.label).toBe('Ниже вашей нормы');
    expect(hrv.reference).toMatch(/Ваш обычный уровень — \d+–\d+ мс/);
  });

  it('gives concrete steps only outside the norm', () => {
    expect(by.get('resting_hr')!.tips).toEqual([]);
    expect(by.get('steps')!.tips[0]).toMatch(/минут ходьбы/);
    expect(by.get('body_fat')!.tips[0]).toMatch(/кг жира/);
    expect(by.get('protein_per_kg')!.tips[0]).toMatch(/добавьте \d+ г/);
    for (const r of report.results) {
      expect(isDeviation(r.zone.tone) && !r.unreliable ? r.tips.length > 0 : true).toBe(true);
      expect(`${r.display} ${r.basis} ${r.reference} ${r.tips.join(' ')}`).not.toMatch(/NaN|undefined|Infinity/);
    }
  });

  it('flags incomplete diary data instead of calling it normal', () => {
    expect(by.get('sodium')!.unreliable).toBe(true);
    expect(report.missing.map((m) => m.key)).toContain('bp_systolic');
  });

  it('treats a deviation within measurement error as borderline', () => {
    const d = dataset({ daily: [['weight', TODAY, 80, null, null], ['body_fat', TODAY, 20.3, null, null]] });
    const r = evaluateNorms(d, lastDays(TODAY, 30)).results.find((x) => x.key === 'body_fat')!;
    expect(r.zone.label).toBe('На границе нормы');
    expect(isDeviation(r.zone.tone)).toBe(false);
    expect(r.tips.length).toBeGreaterThan(0);
  });

  it('treats zone bounds as exclusive upper limits', () => {
    const zones = [
      { below: 60, label: 'a', tone: 'good' as const },
      { below: 80, label: 'b', tone: 'normal' as const },
      { below: Infinity, label: 'c', tone: 'mild' as const },
    ];
    expect(zoneOf(zones, 59.9).label).toBe('a');
    expect(zoneOf(zones, 60).label).toBe('b');
    expect(zoneOf(zones, 500).label).toBe('c');
  });

  it('surfaces uncovered deviations as insights', () => {
    const ids = generateInsights(data).map((i) => i.id);
    expect(ids).toContain('norm-body_fat');
    expect(ids).not.toContain('norm-steps');
  });
});

describe('insights engine', () => {
  it('produces prioritized, actionable insights from realistic data', () => {
    const days = dateRange('2026-08-01', TODAY);
    const daily: DailyTuple[] = [
      ...days.map((d): DailyTuple => ['steps', d, 5000 + (dayNum(d) % 7) * 300, null, null]),
      ...days.map((d): DailyTuple => ['exercise_min', d, 10, null, null]),
      ...days.map((d): DailyTuple => ['hrv', d, 60 + (dayNum(d) % 4), null, null]),
      ...days.map((d): DailyTuple => ['resting_hr', d, 58, null, null]),
    ];
    const sleep = days.slice(-20).map((d) => night(d, 330));
    const insights = generateInsights(dataset({ daily, sleep }));
    const ids = insights.map((i) => i.id);
    expect(ids).toContain('sleep-short');
    expect(ids).toContain('steps-low');
    expect(ids).toContain('who-low');
    // warnings come before good news
    const firstGood = insights.findIndex((i) => i.severity === 'good');
    const lastWarning = insights.map((i) => i.severity).lastIndexOf('warning');
    if (firstGood !== -1) expect(lastWarning).toBeLessThan(firstGood);
    for (const i of insights) {
      expect(i.title.length).toBeGreaterThan(3);
      expect(i.text).not.toMatch(/NaN|undefined|Infinity/);
    }
  });

  it('returns nothing for an empty dataset', () => {
    expect(generateInsights(dataset({}))).toEqual([]);
  });
});
