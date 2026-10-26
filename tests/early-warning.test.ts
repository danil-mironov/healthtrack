import { describe, expect, it } from 'vitest';
import { assessNight, nightSignals, signalEpisodes, type NightlySeries, type SignalMetric } from '../supabase/functions/_shared/early-warning.ts';
import { addDays, dateRange } from '../supabase/functions/_shared/time.ts';

const TODAY = '2026-10-26';
const NORMAL: Record<SignalMetric, [number, number]> = {
  hrv: [60, 3],
  resting_hr: [55, 1],
  respiratory_rate: [15, 0.2],
  wrist_temp: [35.8, 0.05],
  spo2: [96, 0.3],
};

/** 90 ordinary nights with a little day-to-day noise, then `nights` overrides (days ago → values). */
function series(nights: Record<number, Partial<Record<SignalMetric, number | null>>> = {}): NightlySeries {
  const out: NightlySeries = {};
  const dates = dateRange(addDays(TODAY, -89), TODAY);
  for (const metric of Object.keys(NORMAL) as SignalMetric[]) {
    const [mid, step] = NORMAL[metric];
    const m = new Map<string, number>();
    dates.forEach((d, i) => m.set(d, mid + ((i % 5) - 2) * step));
    out[metric] = m;
  }
  for (const [ago, values] of Object.entries(nights)) {
    for (const [metric, v] of Object.entries(values)) {
      const m = out[metric as SignalMetric] as Map<string, number>;
      if (v === null) m.delete(addDays(TODAY, -Number(ago)));
      else m.set(addDays(TODAY, -Number(ago)), v!);
    }
  }
  return out;
}

describe('early warning', () => {
  it('compares each metric with a robust personal norm', () => {
    const s = nightSignals(series({ 0: { resting_hr: 62, hrv: 45 } }), TODAY);
    const rhr = s.find((x) => x.metric === 'resting_hr')!;
    expect(rhr.baseline).toBe(55);
    expect(rhr.level).toBe(2);
    expect(rhr.change).toBe('+7 уд/мин');
    const hrv = s.find((x) => x.metric === 'hrv')!;
    expect(hrv.level).toBe(2);
    expect(hrv.change).toBe('−25 %');
  });

  it('calls a night with fever-like signs a warning', () => {
    const a = assessNight(series({ 0: { resting_hr: 62, respiratory_rate: 16.8, wrist_temp: 36.5 } }), TODAY)!;
    expect(a.level).toBe('warning');
    expect(a.kind).toBe('illness');
    expect(a.body).toMatch(/^Пульс в покое \+7 уд\/мин, частота дыхания \+1,8 вдоха\/мин, температура запястья \+0,7 °C к вашей норме/);
    expect(a.advice.length).toBeGreaterThan(1);
  });

  it('only watches small deviations', () => {
    const a = assessNight(series({ 0: { resting_hr: 58.5, respiratory_rate: 15.9 } }), TODAY)!;
    expect(a.level).toBe('watch');
    expect(a.kind).toBe('illness');
    expect(assessNight(series({ 0: { resting_hr: 58.5, hrv: 52 } }), TODAY)!.kind).toBe('strain');
  });

  it('warns about a high wrist temperature on its own', () => {
    const a = assessNight(series({ 0: { wrist_temp: 37 } }), TODAY)!;
    expect(a).toMatchObject({ level: 'warning', kind: 'temperature' });
  });

  it('notices several nights of poor recovery', () => {
    const tired = { hrv: 52, resting_hr: 57 };
    const a = assessNight(series({ 0: tired, 1: tired, 3: tired }), TODAY, { loadRatio: 1.6 })!;
    expect(a).toMatchObject({ level: 'warning', kind: 'overload' });
    expect(a.body).toContain('в 1,6 раза выше обычной');
    // One bad night is not a pattern
    expect(assessNight(series({ 0: tired }), TODAY)!.kind).not.toBe('overload');
  });

  it('stays quiet within the norm and before the night is in', () => {
    expect(assessNight(series(), TODAY)!.level).toBe('none');
    expect(assessNight(series({ 0: { hrv: null, resting_hr: null } }), TODAY)).toBeNull();
    expect(assessNight({ hrv: new Map([[TODAY, 40]]) }, TODAY)).toBeNull();
  });

  it('groups flagged days into episodes', () => {
    const sick = { resting_hr: 62, respiratory_rate: 16.8 };
    const s = series({ 10: sick, 9: sick, 7: sick });
    const episodes = signalEpisodes(s, dateRange(addDays(TODAY, -20), TODAY));
    expect(episodes).toEqual([{ from: addDays(TODAY, -10), to: addDays(TODAY, -7), kind: 'illness', level: 'warning', title: 'Похоже, организм с чем-то борется' }]);
  });
});
