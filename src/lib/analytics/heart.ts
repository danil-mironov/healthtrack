import { addDays, dateRange } from '@shared/time.ts';
import type { HealthData } from '../data/dataset.ts';
import { clamp, mean, sd, type Point } from './stats.ts';

export interface Baseline {
  mean: number;
  sd: number;
  n: number;
}

/** Mean/SD of a metric over `windowDays` ending the day before `date` (the "normal" range). */
export function baseline(data: HealthData, metric: string, date: string, windowDays = 30, minPoints = 7): Baseline | null {
  const vals = data.series(metric, addDays(date, -windowDays), addDays(date, -1)).map((p) => p.value);
  if (vals.length < minPoints) return null;
  return { mean: mean(vals)!, sd: Math.max(sd(vals) ?? 0, 1e-6), n: vals.length };
}

export interface ReadinessComponent {
  key: 'hrv' | 'rhr' | 'sleep' | 'load';
  label: string;
  score: number;
  weight: number;
  detail: string;
}

export interface Readiness {
  date: string;
  score: number;
  components: ReadinessComponent[];
}

/**
 * Daily readiness 0–100 in the spirit of WHOOP/Oura: HRV and resting HR relative to your own
 * 30-day baseline, last night's sleep vs goal, and yesterday's load vs your usual load.
 */
export function readiness(data: HealthData, date: string): Readiness | null {
  const comps: ReadinessComponent[] = [];
  const pick = (metric: string) => data.value(metric, date) ?? data.value(metric, addDays(date, -1));

  const hrv = pick('hrv');
  const hrvBase = baseline(data, 'hrv', date);
  if (hrv !== null && hrvBase) {
    const z = (hrv - hrvBase.mean) / hrvBase.sd;
    comps.push({
      key: 'hrv',
      label: 'Вариабельность пульса',
      score: clamp(50 + 25 * z, 0, 100),
      weight: 0.35,
      detail: `${Math.round(hrv)} мс при норме ${Math.round(hrvBase.mean)} ± ${Math.round(hrvBase.sd)}`,
    });
  }
  const rhr = pick('resting_hr');
  const rhrBase = baseline(data, 'resting_hr', date);
  if (rhr !== null && rhrBase) {
    const z = (rhr - rhrBase.mean) / Math.max(rhrBase.sd, 1);
    comps.push({
      key: 'rhr',
      label: 'Пульс в покое',
      score: clamp(50 - 25 * z, 0, 100),
      weight: 0.2,
      detail: `${Math.round(rhr)} уд/мин при норме ${Math.round(rhrBase.mean)}`,
    });
  }
  const night = data.sleepByDate.get(date);
  if (night && night.asleep_min > 0) {
    const goal = data.profile.goal_sleep_hours * 60;
    const h = Math.floor(night.asleep_min / 60);
    const m = Math.round(night.asleep_min % 60);
    comps.push({
      key: 'sleep',
      label: 'Сон прошлой ночью',
      score: clamp((night.asleep_min / goal) * 100, 0, 100),
      weight: 0.3,
      detail: `${h} ч ${m} мин из ${data.profile.goal_sleep_hours} ч`,
    });
  }
  const yesterday = addDays(date, -1);
  const loads = dateRange(addDays(date, -28), yesterday).map((d) => data.value('training_load', d) ?? 0);
  const chronic = mean(loads) ?? 0;
  if (chronic > 5) {
    const y = data.value('training_load', yesterday) ?? 0;
    const ratio = y / chronic;
    comps.push({
      key: 'load',
      label: 'Вчерашняя нагрузка',
      score: clamp(100 - 35 * Math.max(0, ratio - 1), 15, 100),
      weight: 0.15,
      detail: ratio < 0.2 ? 'день отдыха' : `${ratio.toFixed(1)}× от обычной`,
    });
  }
  if (comps.length < 2 || !comps.some((c) => c.key === 'hrv' || c.key === 'sleep')) return null;
  const w = comps.reduce((a, c) => a + c.weight, 0);
  return { date, score: Math.round(comps.reduce((a, c) => a + c.score * c.weight, 0) / w), components: comps };
}

export function readinessHistory(data: HealthData, from: string, to: string): Point[] {
  const out: Point[] = [];
  for (const d of dateRange(from, to)) {
    const r = readiness(data, d);
    if (r) out.push({ date: d, value: r.score });
  }
  return out;
}

export function readinessLabel(score: number): { label: string; tone: 'good' | 'warning' | 'serious' } {
  if (score >= 67) return { label: 'Готов к нагрузке', tone: 'good' };
  if (score >= 40) return { label: 'Умеренная нагрузка', tone: 'warning' };
  return { label: 'Нужно восстановление', tone: 'serious' };
}

// Cardiorespiratory fitness percentiles (25th / 50th / 75th) by sex and age decade,
// approximated from the FRIEND registry (Kaminsky et al., 2015/2022), ml/kg/min.
const VO2_NORMS: Record<'male' | 'female', [number, number, number][]> = {
  male: [
    [40.1, 48.0, 55.2],
    [35.9, 42.4, 49.2],
    [31.9, 37.8, 45.0],
    [27.1, 32.6, 39.7],
    [23.7, 28.2, 34.5],
    [20.4, 24.4, 30.4],
  ],
  female: [
    [30.5, 37.6, 44.7],
    [25.3, 30.2, 36.1],
    [22.1, 26.7, 32.4],
    [19.9, 23.4, 27.6],
    [17.2, 20.0, 23.8],
    [15.6, 18.3, 20.8],
  ],
};

export function vo2maxLevel(vo2: number, age: number | null, sex: 'male' | 'female' | null) {
  const s = sex ?? 'male';
  const idx = clamp(Math.floor(((age ?? 30) - 20) / 10), 0, 5);
  const [p25, p50, p75] = VO2_NORMS[s][idx];
  const level = vo2 < p25 ? 0 : vo2 < p50 ? 1 : vo2 < p75 ? 2 : 3;
  const labels = ['Низкий', 'Ниже среднего', 'Выше среднего', 'Высокий'];
  /** Age band of the table row, e.g. "20–29". */
  const ages = idx === 5 ? '70+' : `${20 + idx * 10}–${29 + idx * 10}`;
  return { level, label: labels[level], p25, p50, p75, ages };
}
