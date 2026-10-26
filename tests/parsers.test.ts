import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DailyAggregator } from '../supabase/functions/_shared/aggregate.ts';
import { readAppleHealthExport } from '../supabase/functions/_shared/apple-health-reader.ts';
import { normalizeHae } from '../supabase/functions/_shared/hae.ts';
import { METRIC_BY_KEY, resolveMetric } from '../supabase/functions/_shared/metrics.ts';
import { normalizeShortcut, parseDayKey } from '../supabase/functions/_shared/shortcut.ts';
import { estimate1rm, parseStrongCsv, parseStrongDuration, strongWorkoutRow } from '../supabase/functions/_shared/strong.ts';
import { parseTs, weekStart, zonedLocalToUtc } from '../supabase/functions/_shared/time.ts';
import type { NormalizedBatch } from '../supabase/functions/_shared/types.ts';
import { convertUnit } from '../supabase/functions/_shared/units.ts';
import { normalizeActivityType } from '../supabase/functions/_shared/workout-types.ts';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name));

async function* chunked(buf: Uint8Array, size: number): AsyncIterable<Uint8Array> {
  for (let i = 0; i < buf.length; i += size) yield buf.subarray(i, i + size);
}

const daily = (b: NormalizedBatch, metric: string, date: string) => b.daily.find((r) => r.metric === metric && r.date === date);

describe('time helpers', () => {
  it('parses HealthKit timestamps with offsets', () => {
    const t = parseTs('2026-10-01 08:00:00 +0300')!;
    expect(new Date(t.ms).toISOString()).toBe('2026-10-01T05:00:00.000Z');
    expect(t.date).toBe('2026-10-01');
    expect(t.offsetMin).toBe(180);
    expect(parseTs('2026-10-01T23:30:00-07:00')!.date).toBe('2026-10-01');
  });

  it('converts local wall-clock time in a zone to UTC (with DST)', () => {
    expect(new Date(zonedLocalToUtc('2026-10-12 17:26:51', 'Europe/Moscow')!.ms).toISOString()).toBe('2026-10-12T14:26:51.000Z');
    expect(new Date(zonedLocalToUtc('2026-07-01 12:00:00', 'Europe/Berlin')!.ms).toISOString()).toBe('2026-07-01T10:00:00.000Z');
    expect(new Date(zonedLocalToUtc('2026-01-01 12:00:00', 'Europe/Berlin')!.ms).toISOString()).toBe('2026-01-01T11:00:00.000Z');
  });

  it('computes ISO week starts', () => {
    expect(weekStart('2026-10-26')).toBe('2026-10-26'); // Monday
    expect(weekStart('2026-11-01')).toBe('2026-10-26'); // Sunday
  });
});

describe('units and catalog', () => {
  it('converts HealthKit units', () => {
    expect(convertUnit(418.4, 'kJ', 'kcal')).toBeCloseTo(100, 5);
    expect(convertUnit(100, 'Cal', 'kcal')).toBe(100);
    expect(convertUnit(3.1, 'mi', 'km')).toBeCloseTo(4.989, 3);
    expect(convertUnit(68, 'degF', 'degC')).toBeCloseTo(20, 5);
    expect(convertUnit(180.16, 'mg/dL', 'mmol/L')).toBeCloseTo(10, 1);
    expect(convertUnit(95, 'mmol<180.15588000005408>/L', 'mmol/L')).toBe(95);
  });

  it('resolves metric names from every source', () => {
    expect(resolveMetric('step_count')?.key).toBe('steps');
    expect(resolveMetric('HKQuantityTypeIdentifierBodyMass')?.key).toBe('weight');
    expect(resolveMetric('Weight & Body Mass')?.key).toBe('weight');
    expect(resolveMetric('calories')?.key).toBe('calories_in');
    expect(resolveMetric('definitely_not_a_metric')).toBeUndefined();
  });

  it('normalises workout activity types', () => {
    expect(normalizeActivityType('HKWorkoutActivityTypeTraditionalStrengthTraining')).toBe('strength');
    expect(normalizeActivityType('HKWorkoutActivityTypeFunctionalStrengthTraining')).toBe('functional_strength');
    expect(normalizeActivityType('Outdoor Walk')).toBe('walking');
    expect(normalizeActivityType('HKWorkoutActivityTypeSoccer')).toBe('soccer');
    expect(normalizeActivityType('HKWorkoutActivityTypeStairClimbing')).toBe('stairs');
    expect(normalizeActivityType('HKWorkoutActivityTypeCurling')).toBe('curling');
  });
});

describe('daily aggregation', () => {
  const steps = METRIC_BY_KEY.get('steps')!;
  const t = (hhmm: string) => Date.parse(`2026-10-01T${hhmm}:00Z`);

  it('de-duplicates overlapping watch and phone samples by priority', () => {
    const agg = new DailyAggregator('interval');
    agg.add(steps, '2026-10-01', t('10:00'), t('10:10'), 600, 'My Apple Watch');
    agg.add(steps, '2026-10-01', t('10:05'), t('10:15'), 1000, 'My iPhone');
    // phone sample is half covered by the watch → counts 500
    expect(agg.result()[0].value).toBe(1100);
  });

  it('takes the best single source when samples have no intervals', () => {
    const agg = new DailyAggregator('max-source');
    agg.add(steps, '2026-10-01', t('10:00'), t('10:00'), 600, 'Watch');
    agg.add(steps, '2026-10-01', t('11:00'), t('11:00'), 700, 'Watch');
    agg.add(steps, '2026-10-01', t('10:00'), t('10:00'), 1000, 'iPhone');
    expect(agg.result()[0].value).toBe(1300);
  });
});

describe('Apple Health export parser', () => {
  it('parses a synthetic export end-to-end (streamed in small chunks)', async () => {
    const xml = new Uint8Array(fixture('export_sample.xml'));
    const b = await readAppleHealthExport(chunked(xml, 97), xml.length);

    expect(b.meta.exportDate).toBe('2026-09-07 10:00:00 +0300');
    expect(b.meta.warnings).toEqual([]);
    expect(b.profile).toEqual({ birth_date: '1990-05-17', sex: 'female', height_cm: 168 });

    // 1150 from the watch + only the phone sample the watch did not cover (500)
    expect(daily(b, 'steps', '2026-09-01')?.value).toBe(1650);
    // the scales' weigh-ins only: FatSecret's 69 kg at 07:00 is ignored
    expect(daily(b, 'weight', '2026-09-01')).toMatchObject({ value: 70.4, min: 70.4, max: 71.2 });
    expect(daily(b, 'body_fat', '2026-09-01')?.value).toBe(24.5);
    // official ring values win over raw samples, minus Strong's estimate the watch did not cover
    expect(daily(b, 'active_energy', '2026-09-01')?.value).toBe(492.5);
    expect(daily(b, 'exercise_min', '2026-09-01')?.value).toBe(45);
    expect(daily(b, 'stand_hours', '2026-09-01')?.value).toBe(9);
    expect(daily(b, 'heart_rate', '2026-09-01')).toMatchObject({ value: 120, min: 100, max: 140 });
    expect(daily(b, 'resting_hr', '2026-09-01')?.value).toBe(58);
    // dietary records inside the food correlation must not be double counted
    expect(daily(b, 'calories_in', '2026-09-01')?.value).toBe(350);
    expect(daily(b, 'protein', '2026-09-01')?.value).toBe(12);

    expect(b.sleep).toHaveLength(1);
    expect(b.sleep[0]).toMatchObject({
      date: '2026-09-02',
      asleep_min: 420,
      deep_min: 60,
      core_min: 90,
      rem_min: 270,
      awake_min: 10,
      in_bed_min: 480,
      nap_min: 30,
      tz_offset_min: 180,
      in_bed_start: '2026-09-01T20:00:00.000Z',
    });

    expect(b.food).toEqual([
      expect.objectContaining({ external_id: '999001', meal: 'breakfast', food_name: 'Овсянка с бананом', kcal: 350, protein_g: 12, date: '2026-09-01' }),
    ]);

    expect(b.workouts).toHaveLength(2);
    const [strong, run] = b.workouts;
    expect(strong).toMatchObject({
      source: 'strong',
      external_id: 'strong:2026-09-01 18:05:10',
      local_start: '2026-09-01 18:05:10',
      activity_type: 'strength',
      name: 'Push Day',
      active_kcal: 338, // measured by the watch during the session, not Strong's estimate of 250
      duration_min: 72.5,
      avg_hr: 120, // derived from watch samples during the session
      max_hr: 140,
      indoor: true,
    });
    expect(strong.metadata).toMatchObject({ hr_derived: true, kcal_derived: true });
    expect(b.meta.ignored).toEqual({ 'FatSecret: BodyMass': 1, 'Strong: ActiveEnergyBurned': 1 });
    expect(run).toMatchObject({
      source: 'apple_health',
      activity_type: 'running',
      distance_km: 4.989,
      active_kcal: 320,
      avg_hr: 150,
      max_hr: 172,
      avg_mets: 9.5,
      elevation_m: 45,
      indoor: false,
    });
    expect(run.metadata).toMatchObject({ temperature_c: 20 });
    expect(run.hr_zones).toHaveLength(3);
    expect(b.rings).toEqual([
      { date: '2026-09-01', move_kcal: 512.5, move_goal: 500, exercise_min: 45, exercise_goal: 30, stand_hours: 9, stand_goal: 12 },
    ]);
  });
});

describe('Strong CSV', () => {
  const parsed = parseStrongCsv(fixture('strong_sample.csv').toString('utf8'));

  it('groups rows into workouts and sets', () => {
    expect(parsed.workouts.map((w) => [w.local_start, w.name, w.sets.length])).toEqual([
      ['2026-09-01 18:05:10', 'Push Day', 5],
      ['2026-09-04 09:30:00', 'Pull, Legs', 4],
      ['2026-09-06 20:00:00', 'Quick', 1],
    ]);
    const bench = parsed.workouts[0].sets.filter((s) => s.exercise === 'Bench Press (Barbell)');
    expect(bench.map((s) => [s.set_order, s.weight_kg, s.reps, s.rpe])).toEqual([
      [1, 60, 8, null],
      [2, 62.5, 6, 8],
      [3, 62.5, 5, 9],
    ]);
  });

  it('handles warm-ups, rest timers and cardio rows', () => {
    const pull = parsed.workouts[1];
    expect(pull.sets[0]).toMatchObject({ exercise: 'Lat Pulldown (Cable)', set_type: 'warmup', weight_kg: 30 });
    expect(pull.sets.map((s) => s.exercise_order)).toEqual([1, 1, 2, 3]);
    expect(pull.sets[3]).toMatchObject({ exercise: 'Elliptical Machine', distance_km: 2.2, seconds: 1200 });
  });

  it('parses durations and builds workout rows in the profile time zone', () => {
    expect(parseStrongDuration('1h 32m')).toBe(92);
    expect(parseStrongDuration('56m')).toBe(56);
    expect(parseStrongDuration('35s')).toBeCloseTo(0.58, 2);
    const row = strongWorkoutRow(parsed.workouts[0], 'Europe/Moscow')!;
    expect(row).toMatchObject({ start_at: '2026-09-01T15:05:10.000Z', end_at: '2026-09-01T16:17:10.000Z', source: 'strong', tz_offset_min: 180 });
  });

  it('rejects unrelated CSV files', () => {
    expect(parseStrongCsv('a,b\n1,2').workouts).toEqual([]);
  });

  it('estimates 1RM', () => {
    expect(estimate1rm(100, 1)).toBe(100);
    expect(estimate1rm(100, 10)).toBeCloseTo(133.3, 1);
    expect(estimate1rm(0, 10)).toBeNull();
  });
});

describe('Health Auto Export payloads', () => {
  const payload = {
    data: {
      metrics: [
        { name: 'step_count', units: 'count', data: [{ date: '2026-10-25 00:00:00 +0300', qty: 8000, source: 'Watch|iPhone' }, { date: '2026-10-26 00:00:00 +0300', qty: 1500 }] },
        { name: 'active_energy', units: 'kJ', data: [{ date: '2026-10-25 00:00:00 +0300', qty: 2092 }] },
        { name: 'heart_rate', units: 'count/min', data: [{ date: '2026-10-25 00:00:00 +0300', Min: 45, Avg: 62, Max: 150, source: 'Watch' }] },
        { name: 'weight_body_mass', units: 'kg', data: [{ date: '2026-10-25 08:00:00 +0300', qty: 72.5 }] },
        { name: 'body_fat_percentage', units: '%', data: [{ date: '2026-10-25 08:00:00 +0300', qty: 18.2 }] },
        { name: 'blood_oxygen_saturation', units: '%', data: [{ date: '2026-10-25 08:00:00 +0300', qty: 0.97 }] },
        {
          name: 'sleep_analysis',
          units: 'hr',
          data: [
            {
              date: '2026-10-25 00:00:00 +0300',
              asleep: 0,
              core: 4.5,
              deep: 1.2,
              rem: 1.6,
              awake: 0.2,
              inBed: 7.8,
              sleepStart: '2026-10-25 00:30:00 +0300',
              sleepEnd: '2026-10-25 08:00:00 +0300',
              inBedStart: '2026-10-25 00:10:00 +0300',
              inBedEnd: '2026-10-25 08:05:00 +0300',
              source: 'Watch',
            },
          ],
        },
        { name: 'blood_pressure', units: 'mmHg', data: [{ date: '2026-10-25 09:00:00 +0300', systolic: 120, diastolic: 80 }] },
        { name: 'some_unknown_metric', units: 'x', data: [{ date: '2026-10-25 00:00:00 +0300', qty: 1 }] },
      ],
      workouts: [
        {
          id: 'W1',
          name: 'Outdoor Run',
          start: '2026-10-25 07:00:00 +0300',
          end: '2026-10-25 07:30:00 +0300',
          duration: 1800,
          activeEnergyBurned: { qty: 300, units: 'kcal' },
          distance: { qty: 5, units: 'km' },
          heartRate: { min: { qty: 100, units: 'bpm' }, avg: { qty: 150, units: 'bpm' }, max: { qty: 175, units: 'bpm' } },
          isIndoor: false,
        },
      ],
    },
  };
  const b = normalizeHae(payload);

  it('maps metrics, units and percentages', () => {
    expect(daily(b, 'steps', '2026-10-25')?.value).toBe(8000);
    expect(daily(b, 'steps', '2026-10-26')?.value).toBe(1500);
    expect(daily(b, 'active_energy', '2026-10-25')?.value).toBe(500);
    expect(daily(b, 'heart_rate', '2026-10-25')).toMatchObject({ value: 62, min: 45, max: 150 });
    expect(daily(b, 'weight', '2026-10-25')?.value).toBe(72.5);
    expect(daily(b, 'body_fat', '2026-10-25')?.value).toBe(18.2);
    expect(daily(b, 'spo2', '2026-10-25')?.value).toBe(97);
    expect(daily(b, 'bp_systolic', '2026-10-25')?.value).toBe(120);
    expect(daily(b, 'bp_diastolic', '2026-10-25')?.value).toBe(80);
    expect(b.meta.skippedTypes).toEqual({ some_unknown_metric: 1 });
    expect(b.meta.sources).toEqual(expect.arrayContaining(['Watch', 'iPhone']));
  });

  it('maps aggregated sleep', () => {
    expect(b.sleep[0]).toMatchObject({ date: '2026-10-25', asleep_min: 438, deep_min: 72, core_min: 270, rem_min: 96, awake_min: 12, in_bed_min: 468 });
  });

  it('maps workouts', () => {
    expect(b.workouts[0]).toMatchObject({
      source: 'hae',
      activity_type: 'running',
      distance_km: 5,
      active_kcal: 300,
      avg_hr: 150,
      max_hr: 175,
      min_hr: 100,
      duration_min: 30,
      indoor: false,
      external_id: 'hae:W1',
      start_at: '2026-10-25T04:00:00.000Z',
    });
  });

  it('builds nights from unaggregated sleep stages', () => {
    const raw = normalizeHae({
      data: {
        metrics: [
          {
            name: 'sleep_analysis',
            units: 'hr',
            data: [
              { startDate: '2026-10-24 23:00:00 +0300', endDate: '2026-10-25 03:00:00 +0300', qty: 4, value: 'Core', source: 'Watch' },
              { startDate: '2026-10-25 03:00:00 +0300', endDate: '2026-10-25 04:00:00 +0300', qty: 1, value: 'Deep', source: 'Watch' },
              { startDate: '2026-10-25 04:00:00 +0300', endDate: '2026-10-25 06:30:00 +0300', qty: 2.5, value: 'REM', source: 'Watch' },
            ],
          },
        ],
      },
    });
    expect(raw.sleep[0]).toMatchObject({ date: '2026-10-25', asleep_min: 450, deep_min: 60, rem_min: 150, core_min: 240 });
  });
});

describe('Shortcuts JSON', () => {
  it('accepts loose numbers, Russian dates and sleep hours', () => {
    const b = normalizeShortcut({ days: [{ date: '25.10.2026', steps: '12 345', weight: '72,4', sleep_hours: 7.5, unknown_x: 1 }] });
    expect(daily(b, 'steps', '2026-10-25')?.value).toBe(12345);
    expect(daily(b, 'weight', '2026-10-25')?.value).toBe(72.4);
    expect(b.sleep[0]).toMatchObject({ date: '2026-10-25', asleep_min: 450 });
    expect(b.meta.skippedTypes).toEqual({ unknown_x: 1 });
  });

  it('accepts the samples form', () => {
    const b = normalizeShortcut({ samples: [{ metric: 'active_energy', date: '2026-10-25', value: 1046, unit: 'kJ' }] });
    expect(daily(b, 'active_energy', '2026-10-25')?.value).toBeCloseTo(250, 0);
  });

  it('parses day keys', () => {
    expect(parseDayKey('2026-10-25T23:59:00+03:00')).toBe('2026-10-25');
    expect(parseDayKey('5.3.2026')).toBe('2026-03-05');
    expect(parseDayKey('nope')).toBeNull();
  });
});
