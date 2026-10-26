import { describe, expect, it } from 'vitest';
import { normalizeHae } from '../supabase/functions/_shared/hae.ts';
import { dateParser, isShortcutText, numberParser, parseShortcutText } from '../supabase/functions/_shared/shortcut-text.ts';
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

describe('shortcut number and date formats', () => {
  it('learns the decimal separator from the probe', () => {
    expect(numberParser('1234,5')('82,4')).toBe(82.4);
    expect(numberParser('1 234,5')('12 345')).toBe(12345);
    expect(numberParser('1.234,5')('1.234,5')).toBe(1234.5);
    expect(numberParser('1,234.5')('12,345.6')).toBe(12345.6);
    expect(numberParser('1234.5')('−0.25')).toBe(-0.25);
    expect(numberParser()('7,5')).toBe(7.5);
    expect(numberParser()('abc')).toBeNull();
  });

  it('reads the custom format and localized fallbacks', () => {
    const parse = dateParser({ timeZone: 'Europe/Moscow' });
    expect(parse('2026-10-24 21:15:30 +0300')).toMatchObject({ date: '2026-10-24', offsetMin: 180 });
    expect(parse('2026-10-24T21:15:30+03:00')?.ms).toBe(Date.UTC(2026, 9, 24, 18, 15, 30));
    expect(parse('24 окт. 2026 г., 21:15:30')?.ms).toBe(Date.UTC(2026, 9, 24, 18, 15, 30));
    expect(parse('24.10.2026, 21:15')?.ms).toBe(Date.UTC(2026, 9, 24, 18, 15));
    expect(parse('Oct 24, 2026 at 9:15:30 PM')?.ms).toBe(Date.UTC(2026, 9, 24, 18, 15, 30));
    expect(parse('10/24/26, 12:05 AM')?.ms).toBe(Date.UTC(2026, 9, 23, 21, 5));
    expect(parse('вчера')).toBeNull();
  });
});

const lines = (...xs: (string | number)[]) => xs.join('\n');

const PAYLOAD = lines(
  'HEALTHTRACK/1',
  'now: 2026-10-26 14:05:00 +0300',
  'since: 2026-10-24 00:00:00 +0300',
  'number: 1 234,5',
  // the phone counted 1000 steps, the watch covered the same ten minutes with 600 + 550
  '#steps start',
  '2026-10-24 10:00:00 +0300',
  '2026-10-24 10:00:00 +0300',
  '2026-10-24 10:05:00 +0300',
  '#steps end',
  '2026-10-24 10:10:00 +0300',
  '2026-10-24 10:05:00 +0300',
  '2026-10-24 10:10:00 +0300',
  '#steps value',
  '1 000',
  '600',
  '550',
  '#steps unit',
  'count',
  'count',
  'count',
  '#steps source',
  'iPhone (Test)',
  'Apple Watch (Test)',
  'Apple Watch (Test)',
  // watch energy during a Strong session; Strong's own estimate is dropped
  '#active_energy start',
  '2026-10-24 18:05:00 +0300',
  '2026-10-24 18:30:00 +0300',
  '2026-10-24 19:00:00 +0300',
  '#active_energy end',
  '2026-10-24 18:30:00 +0300',
  '2026-10-24 19:00:00 +0300',
  '2026-10-24 19:10:00 +0300',
  '#active_energy value',
  '100',
  '120,5',
  '40',
  '#active_energy unit',
  'kcal',
  'kcal',
  'kcal',
  '#active_energy source',
  'Apple Watch (Test)',
  'Apple Watch (Test)',
  'Strong',
  '#heart_rate start',
  '2026-10-24 18:10:00 +0300',
  '2026-10-24 18:20:00 +0300',
  '2026-10-24 18:30:00 +0300',
  '2026-10-24 18:40:00 +0300',
  '2026-10-24 18:50:00 +0300',
  '#heart_rate value',
  '110',
  '130',
  '120',
  '140',
  '100',
  '#heart_rate unit',
  'count/min',
  'count/min',
  'count/min',
  'count/min',
  'count/min',
  '#heart_rate source',
  'Apple Watch (Test)',
  'Apple Watch (Test)',
  'Apple Watch (Test)',
  'Apple Watch (Test)',
  'Apple Watch (Test)',
  // the scales weigh, FatSecret's copy of the weight is ignored
  '#weight start',
  '2026-10-24 07:00:00 +0300',
  '2026-10-24 08:00:00 +0300',
  '#weight value',
  '69',
  '82,4',
  '#weight unit',
  'kg',
  'kg',
  '#weight source',
  'fatsecret',
  'OKOK·International Version',
  '#body_fat start',
  '2026-10-24 08:00:00 +0300',
  '#body_fat value',
  '0,245',
  '#body_fat unit',
  '%',
  '#body_fat source',
  'OKOK·International Version',
  // two foods at FatSecret's breakfast time
  '#calories_in start',
  '2026-10-24 08:00:00 +0300',
  '2026-10-24 08:00:00 +0300',
  '#calories_in value',
  '350',
  '150',
  '#calories_in unit',
  'kcal',
  'kcal',
  '#calories_in source',
  'fatsecret',
  'fatsecret',
  '#protein start',
  '2026-10-24 08:00:00 +0300',
  '2026-10-24 08:00:00 +0300',
  '#protein value',
  '12',
  '8,5',
  '#protein unit',
  'g',
  'g',
  '#protein source',
  'fatsecret',
  'fatsecret',
  // localized dates on a phone that ignored the format
  '#resting_hr start',
  '24 окт. 2026 г., 9:15:00',
  '#resting_hr value',
  '58',
  '#resting_hr unit',
  'count/min',
  '#resting_hr source',
  'Apple Watch (Test)',
  // a night in Russian; the previous one began before the window and is incomplete
  '#sleep start',
  '2026-10-24 00:00:30 +0300',
  '2026-10-24 23:00:00 +0300',
  '2026-10-24 23:30:00 +0300',
  '2026-10-25 01:00:00 +0300',
  '2026-10-25 02:00:00 +0300',
  '2026-10-25 02:10:00 +0300',
  '#sleep end',
  '2026-10-24 06:30:00 +0300',
  '2026-10-25 07:00:00 +0300',
  '2026-10-25 01:00:00 +0300',
  '2026-10-25 02:00:00 +0300',
  '2026-10-25 02:10:00 +0300',
  '2026-10-25 06:40:00 +0300',
  '#sleep value',
  'Базовый',
  'В постели',
  'Базовый',
  'Глубокий',
  'Бодрствование',
  'Быстрый',
  '#sleep source',
  'Apple Watch (Test)',
  'iPhone (Test)',
  'Apple Watch (Test)',
  'Apple Watch (Test)',
  'Apple Watch (Test)',
  'Apple Watch (Test)',
  '#stand_hour start',
  '2026-10-24 10:00:00 +0300',
  '2026-10-24 11:00:00 +0300',
  '2026-10-24 12:00:00 +0300',
  '#stand_hour end',
  '2026-10-24 11:00:00 +0300',
  '2026-10-24 12:00:00 +0300',
  '2026-10-24 13:00:00 +0300',
  '#stand_hour value',
  'С разминкой',
  'Ожидание',
  'С разминкой',
  '#stand_hour source',
  'Apple Watch (Test)',
  'Apple Watch (Test)',
  'Apple Watch (Test)',
  // a broken block: one value is missing
  '#flights start',
  '2026-10-24 09:00:00 +0300',
  '2026-10-24 09:30:00 +0300',
  '#flights value',
  '2',
  // nothing found for this type
  '#hrv start',
  '#hrv value',
  '',
);

describe('shortcut text payload', () => {
  const sync = parseShortcutText(PAYLOAD, { timeZone: 'Europe/Moscow' });
  const b = sync.batch;
  const daily = (metric: string, date = '2026-10-24') => b.daily.find((d) => d.metric === metric && d.date === date);

  it('is recognised by its first line', () => {
    expect(isShortcutText(PAYLOAD)).toBe(true);
    expect(isShortcutText('Date,Workout Name')).toBe(false);
  });

  it('de-duplicates devices and applies the source policy', () => {
    expect(daily('steps')?.value).toBe(1150);
    expect(daily('active_energy')?.value).toBe(220.5);
    expect(daily('weight')?.value).toBe(82.4);
    expect(daily('body_fat')?.value).toBe(24.5);
    expect(daily('resting_hr')?.value).toBe(58);
    expect(daily('heart_rate')).toMatchObject({ value: 120, min: 100, max: 140 });
    expect(daily('stand_hours')?.value).toBe(2);
    expect(daily('calories_in')?.value).toBe(500);
    expect(daily('protein')?.value).toBe(20.5);
    expect(b.meta.ignored).toEqual({ 'Strong: active_energy': 1, 'FatSecret: weight': 1 });
  });

  it('builds meals from foods that share a time', () => {
    expect(b.food).toEqual([
      expect.objectContaining({
        source: 'fatsecret',
        external_id: 'meal:2026-10-24T05:00:00.000Z',
        date: '2026-10-24',
        meal: 'breakfast',
        food_name: null,
        kcal: 500,
        protein_g: 20.5,
      }),
    ]);
  });

  it('keeps only nights that began inside the window', () => {
    expect(b.sleep).toHaveLength(1);
    expect(b.sleep[0]).toMatchObject({ date: '2026-10-25', deep_min: 60, core_min: 90, rem_min: 270, awake_min: 10, in_bed_min: 480 });
  });

  it('reports broken blocks and counts lines', () => {
    expect(daily('flights')).toBeUndefined();
    expect(b.meta.warnings).toEqual([expect.stringContaining('flights')]);
    expect(sync.blocks['steps.start']).toBe(3);
    expect(sync.blocks['hrv.start']).toBe(0);
    expect(sync.since?.ms).toBe(Date.UTC(2026, 9, 23, 21));
  });

  it('measures heart rate and energy of a session from the watch samples', () => {
    const from = Date.UTC(2026, 9, 24, 15, 5); // 18:05 MSK
    const to = Date.UTC(2026, 9, 24, 16, 17); // 19:17 MSK
    // 100 + 120.5 from the watch; Strong's 40 kcal does not count
    expect(sync.workoutStats(from, to, 180)).toEqual({ avg_hr: 120, min_hr: 100, max_hr: 140, active_kcal: 220.5 });
    // the watch recorded energy for less than half of a three-hour window: calories stay unknown
    expect(sync.workoutStats(from, from + 3 * 3600_000, 180).active_kcal).toBeNull();
  });

  it('drops the first day when the window does not start at its midnight', () => {
    const late = parseShortcutText(PAYLOAD.replace('since: 2026-10-24 00:00:00 +0300', 'since: 2026-10-24 06:00:00 +0300'));
    expect(late.batch.daily.filter((d) => d.date === '2026-10-24')).toEqual([]);
    expect(late.batch.food).toEqual([]);
    expect(late.batch.sleep.map((n) => n.date)).toEqual(['2026-10-25']);
  });

  it('understands English stage names and missing headers', () => {
    const en = parseShortcutText(
      lines(
        'HEALTHTRACK/1',
        '#sleep start',
        '2026-10-24 23:30:00 +0300',
        '2026-10-25 03:00:00 +0300',
        '#sleep end',
        '2026-10-25 03:00:00 +0300',
        '2026-10-25 07:00:00 +0300',
        '#sleep value',
        'Asleep Core',
        'REM',
        '#sleep source',
        'Apple Watch',
        'Apple Watch',
      ),
    );
    expect(en.since).toBeNull();
    expect(en.batch.sleep[0]).toMatchObject({ date: '2026-10-25', core_min: 210, rem_min: 240 });
  });
});
