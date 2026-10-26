import { describe, expect, it } from 'vitest';
import { normalizeHae } from '../supabase/functions/_shared/hae.ts';
import { normalizeAppPayload, type AppPayload } from '../supabase/functions/_shared/app-sync.ts';
import { acceptsHkRecord, acceptsMetric } from '../supabase/functions/_shared/source-policy.ts';

describe('source policy', () => {
  it('takes only meals from FatSecret and only workouts from Strong', () => {
    expect(acceptsHkRecord('fatsecret', 'HKQuantityTypeIdentifierDietaryEnergyConsumed')).toBe(true);
    expect(acceptsHkRecord('FatSecret', 'HKQuantityTypeIdentifierBodyMass')).toBe(false);
    expect(acceptsHkRecord('FatSecret', 'HKQuantityTypeIdentifierActiveEnergyBurned')).toBe(false);
    expect(acceptsHkRecord('Strong', 'HKQuantityTypeIdentifierActiveEnergyBurned')).toBe(false);
    expect(acceptsHkRecord('Strong', 'HKCategoryTypeIdentifierMindfulSession')).toBe(false);
    expect(acceptsHkRecord('OKOK·International Version', 'HKQuantityTypeIdentifierBodyMass')).toBe(true);
    expect(acceptsHkRecord('Apple Watch — Test', 'HKQuantityTypeIdentifierActiveEnergyBurned')).toBe(true);
    // "Strong" must be the app, not any source that contains the word
    expect(acceptsHkRecord('Strongman Watch', 'HKQuantityTypeIdentifierStepCount')).toBe(true);

    expect(acceptsMetric('fatsecret', 'protein')).toBe(true);
    expect(acceptsMetric('fatsecret', 'weight')).toBe(false);
    expect(acceptsMetric('fatsecret', null)).toBe(false);
    expect(acceptsMetric('Strong', 'active_energy')).toBe(false);
    // merged Health Auto Export sources are kept unless every part is restricted
    expect(acceptsMetric('Apple Watch|Strong', 'active_energy')).toBe(true);
    expect(acceptsMetric('Strong|FatSecret', 'active_energy')).toBe(false);
  });

  it('applies to Health Auto Export samples too', () => {
    const b = normalizeHae(
      {
        data: {
          metrics: [
            {
              name: 'weight_body_mass',
              units: 'kg',
              data: [
                { date: '2026-09-01 07:00:00 +0300', qty: 69, source: 'FatSecret' },
                { date: '2026-09-01 08:00:00 +0300', qty: 70.4, source: 'OKOK' },
              ],
            },
            { name: 'active_energy', units: 'kcal', data: [{ date: '2026-09-01 19:00:00 +0300', qty: 20, source: 'Strong' }] },
          ],
        },
      },
      { summarized: false },
    );
    expect(b.daily.find((d) => d.metric === 'weight')?.value).toBe(70.4);
    expect(b.daily.find((d) => d.metric === 'active_energy')).toBeUndefined();
    expect(b.meta.ignored).toEqual({ 'FatSecret: weight': 1, 'Strong: active_energy': 1 });
  });
});

const base: AppPayload = { format: 'healthtrack.app.v1', range: { from: '2026-10-24', to: '2026-10-26' } };

describe('iPhone app payload', () => {
  it('stores daily statistics as they are and keeps them inside the range', () => {
    const b = normalizeAppPayload({
      ...base,
      daily: [
        { date: '2026-10-24', metric: 'steps', value: 12344.999999, source: 'HealthKit' },
        { date: '2026-10-25', metric: 'heart_rate', value: 68, min: 48, max: 162 },
        { date: '2026-10-23', metric: 'steps', value: 1 }, // outside the window
        { date: '2026-10-24', metric: 'bogus', value: 1 },
      ],
    });
    expect(b.daily).toEqual([
      { date: '2026-10-24', metric: 'steps', value: 12345, min: null, max: null, samples: null, source: 'HealthKit' },
      { date: '2026-10-25', metric: 'heart_rate', value: 68, min: 48, max: 162, samples: null, source: 'HealthKit' },
    ]);
    expect(b.meta.skippedTypes).toEqual({ bogus: 1 });
    expect(b.meta).toMatchObject({ firstDate: '2026-10-24', lastDate: '2026-10-26' });
  });

  it('aggregates single readings with the source policy', () => {
    const b = normalizeAppPayload({
      ...base,
      samples: [
        { metric: 'weight', start: '2026-10-25T07:00:00+03:00', end: '2026-10-25T07:00:00+03:00', value: 69, source: 'FatSecret' },
        { metric: 'weight', start: '2026-10-25T08:01:00+03:00', end: '2026-10-25T08:01:00+03:00', value: 82.4, source: 'OKOK·International Version' },
        { metric: 'weight', start: '2026-10-25T21:00:00+03:00', end: '2026-10-25T21:00:00+03:00', value: 83.1, source: 'OKOK·International Version' },
        { metric: 'vo2max', start: '2026-10-25T10:00:00+03:00', end: '2026-10-25T10:00:00+03:00', value: 44.2, source: 'Apple Watch' },
      ],
    });
    // the first weigh-in of the day from the scales; FatSecret's copy is ignored
    expect(b.daily.find((d) => d.metric === 'weight')).toMatchObject({ value: 82.4, min: 82.4, max: 83.1 });
    expect(b.daily.find((d) => d.metric === 'vo2max')?.value).toBe(44.2);
    expect(b.meta.ignored).toEqual({ 'FatSecret: weight': 1 });
  });

  it('builds the nights of the window from sleep stages', () => {
    const b = normalizeAppPayload({
      ...base,
      sleep: [
        { start: '2026-10-24T23:30:00+03:00', end: '2026-10-25T03:00:00+03:00', stage: 'core', source: 'Apple Watch' },
        { start: '2026-10-25T03:00:00+03:00', end: '2026-10-25T04:00:00+03:00', stage: 'deep', source: 'Apple Watch' },
        { start: '2026-10-25T04:00:00+03:00', end: '2026-10-25T07:00:00+03:00', stage: 'rem', source: 'Apple Watch' },
        { start: '2026-10-24T23:00:00+03:00', end: '2026-10-25T07:10:00+03:00', stage: 'in_bed', source: 'iPhone' },
        // the night that ended on the 23rd is outside the window
        { start: '2026-10-22T23:30:00+03:00', end: '2026-10-23T07:00:00+03:00', stage: 'core', source: 'Apple Watch' },
        { start: '2026-10-25T13:00:00+03:00', end: '2026-10-25T13:30:00+03:00', stage: 'bogus' as never, source: 'Apple Watch' },
      ],
    });
    expect(b.sleep.map((n) => n.date)).toEqual(['2026-10-25']);
    expect(b.sleep[0]).toMatchObject({ asleep_min: 450, core_min: 210, deep_min: 60, rem_min: 180, in_bed_min: 490, tz_offset_min: 180 });
  });

  it('maps workouts, keeping Strong sessions mergeable with its CSV', () => {
    const b = normalizeAppPayload({
      ...base,
      workouts: [
        {
          start_at: '2026-10-25T17:26:51+03:00',
          end_at: '2026-10-25T18:56:40+03:00',
          source_name: 'Strong',
          activity_type: 'HKWorkoutActivityTypeTraditionalStrengthTraining',
          name: 'Push Day',
          duration_min: 89.8,
          active_kcal: 65.7,
          avg_hr: 119,
          metadata: { kcal_derived: true, hr_derived: true },
        },
        {
          start_at: '2026-10-26T19:00:00+03:00',
          end_at: '2026-10-26T20:30:00+03:00',
          source_name: 'Apple Watch',
          external_id: 'hk:6F2C',
          activity_type: 'HKWorkoutActivityTypeSoccer',
          duration_min: 90,
          distance_km: 7.4,
          active_kcal: 812,
          avg_hr: 151,
          hr_zones: [{ min: null, max: 120, minutes: 10 }],
        },
      ],
    });
    expect(b.workouts[0]).toMatchObject({
      source: 'strong',
      external_id: 'strong:2026-10-25 17:26:51',
      local_start: '2026-10-25 17:26:51',
      tz_offset_min: 180,
      activity_type: 'strength',
      start_at: '2026-10-25T14:26:51.000Z',
      active_kcal: 65.7,
    });
    expect(b.workouts[1]).toMatchObject({ source: 'apple_health', external_id: 'hk:6F2C', activity_type: 'soccer', distance_km: 7.4, avg_hr: 151 });
  });

  it('takes the food diary with names only from food apps', () => {
    const entry = { date: '2026-10-25', eaten_at: '2026-10-25T05:00:00.000Z', meal: 'Завтрак', food_name: 'Овсянка', kcal: 350, protein_g: 12 };
    const b = normalizeAppPayload({
      ...base,
      food: [
        { ...entry, source: 'FatSecret', external_id: '999001' },
        { ...entry, source: 'Strong', external_id: 'x' },
        { ...entry, source: 'fatsecret', external_id: '999002', date: '2026-10-20' }, // outside the window
      ],
      rings: [{ date: '2026-10-25', move_kcal: 640, move_goal: 600, exercise_min: 41, exercise_goal: 30, stand_hours: 11, stand_goal: 12 }],
      profile: { birth_date: '1990-05-17', sex: 'male', height_cm: 181.4 },
    });
    expect(b.food).toEqual([expect.objectContaining({ source: 'fatsecret', external_id: '999001', meal: 'breakfast', food_name: 'Овсянка', kcal: 350 })]);
    expect(b.meta.ignored).toEqual({ 'Strong: food': 1 });
    expect(b.rings).toHaveLength(1);
    expect(b.profile).toEqual({ birth_date: '1990-05-17', sex: 'male', height_cm: 181 });
  });

  it('rejects a payload without a valid range', () => {
    expect(() => normalizeAppPayload({ ...base, range: { from: '2026-10-26', to: '2026-10-24' } })).toThrow(/range/);
  });
});
