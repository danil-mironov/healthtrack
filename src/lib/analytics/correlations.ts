import { addDays, dateRange } from '@shared/time.ts';
import type { HealthData } from '../data/dataset.ts';
import { metricMeta } from '../data/dataset.ts';
import { linearRegression, pearson, type Correlation } from './stats.ts';

export interface PairPoint {
  date: string;
  x: number;
  y: number;
}

export interface PairResult {
  x: string;
  y: string;
  /** y is taken `lag` days after x. */
  lag: number;
  points: PairPoint[];
  corr: Correlation | null;
  slope: number | null;
  intercept: number | null;
}

export function pairSeries(data: HealthData, x: string, y: string, lag: number, from: string, to: string): PairResult {
  const points: PairPoint[] = [];
  for (const d of dateRange(from, to)) {
    const xv = data.value(x, d);
    if (xv === null) continue;
    const yv = data.value(y, addDays(d, lag));
    if (yv === null) continue;
    points.push({ date: d, x: xv, y: yv });
  }
  const corr = pearson(
    points.map((p) => p.x),
    points.map((p) => p.y),
  );
  const reg = points.length >= 3 ? linearRegression(points.map((p) => p.x), points.map((p) => p.y)) : null;
  return { x, y, lag, points, corr, slope: reg?.slope ?? null, intercept: reg?.intercept ?? null };
}

/** Curated hypotheses worth checking (x on day D → y on day D + lag). */
export const CANDIDATE_PAIRS: [string, string, number][] = [
  ['steps', 'sleep_hours', 1],
  ['active_energy', 'sleep_hours', 1],
  ['training_load', 'hrv', 1],
  ['training_load', 'resting_hr', 1],
  ['training_load', 'sleep_deep', 1],
  ['sleep_hours', 'hrv', 0],
  ['sleep_hours', 'resting_hr', 0],
  ['sleep_hours', 'steps', 0],
  ['sleep_hours', 'calories_in', 0],
  ['sleep_hours', 'mood', 0],
  ['sleep_hours', 'energy_level', 0],
  ['sleep_efficiency', 'hrv', 0],
  ['bedtime', 'sleep_hours', 0],
  ['bedtime', 'hrv', 0],
  ['daylight_min', 'sleep_hours', 1],
  ['daylight_min', 'mood', 0],
  ['calories_in', 'sleep_hours', 1],
  ['protein', 'hrv', 1],
  ['sugar', 'sleep_hours', 1],
  ['alcohol', 'hrv', 1],
  ['alcohol', 'sleep_hours', 1],
  ['caffeine', 'sleep_hours', 1],
  ['stress', 'hrv', 0],
  ['stress', 'sleep_hours', 1],
  ['hrv', 'mood', 0],
  ['steps', 'mood', 0],
  ['workout_min', 'mood', 0],
  ['workout_min', 'energy_level', 1],
];

export interface DiscoveredCorrelation extends Omit<PairResult, 'points'> {
  n: number;
  r: number;
  text: string;
}

const X_PHRASE: Record<string, string> = {
  steps: 'Чем больше шагов',
  active_energy: 'Чем больше активных калорий',
  training_load: 'Чем выше тренировочная нагрузка',
  workout_min: 'Чем дольше тренировки',
  sleep_hours: 'Чем дольше сон',
  sleep_efficiency: 'Чем эффективнее сон',
  bedtime: 'Чем позже вы ложитесь',
  daylight_min: 'Чем больше времени на дневном свету',
  calories_in: 'Чем больше калорий в рационе',
  protein: 'Чем больше белка',
  sugar: 'Чем больше сахара',
  alcohol: 'Чем больше алкоголя',
  caffeine: 'Чем больше кофеина',
  stress: 'Чем выше стресс',
  hrv: 'Чем выше HRV',
};

// [phrase when y goes up, phrase when y goes down]
const Y_PHRASE: Record<string, [string, string]> = {
  sleep_hours: ['тем дольше сон', 'тем короче сон'],
  sleep_deep: ['тем больше глубокого сна', 'тем меньше глубокого сна'],
  hrv: ['тем выше HRV', 'тем ниже HRV'],
  resting_hr: ['тем выше пульс покоя', 'тем ниже пульс покоя'],
  steps: ['тем больше шагов', 'тем меньше шагов'],
  calories_in: ['тем больше вы едите', 'тем меньше вы едите'],
  mood: ['тем лучше настроение', 'тем хуже настроение'],
  energy_level: ['тем больше энергии', 'тем меньше энергии'],
};

const SLEEP_Y = new Set(['sleep_hours', 'sleep_deep']);

function describe(x: string, y: string, lag: number, r: number): string {
  const xs = X_PHRASE[x] ?? `Чем выше «${metricMeta(x).label.toLowerCase()}»`;
  const yp = Y_PHRASE[y];
  const ys = yp ? yp[r > 0 ? 0 : 1] : `тем ${r > 0 ? 'выше' : 'ниже'} «${metricMeta(y).label.toLowerCase()}»`;
  const when = lag === 1 ? (SLEEP_Y.has(y) ? ' следующей ночью' : ' на следующий день') : lag > 1 ? ` через ${lag} дн.` : '';
  return `${xs}, ${ys}${when}`;
}

/** Correlations with |r| ≥ minR, enough data and p < 0.05, strongest first. */
export function discoverCorrelations(data: HealthData, from: string, to: string, minR = 0.25, minN = 20): DiscoveredCorrelation[] {
  const out: DiscoveredCorrelation[] = [];
  for (const [x, y, lag] of CANDIDATE_PAIRS) {
    if (!data.has(x) || !data.has(y)) continue;
    const res = pairSeries(data, x, y, lag, from, to);
    const c = res.corr;
    if (!c || c.n < minN || Math.abs(c.r) < minR || c.p >= 0.05) continue;
    const { points: _points, ...rest } = res;
    out.push({ ...rest, n: c.n, r: c.r, text: describe(x, y, lag, c.r) });
  }
  return out.sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
}

export function correlationStrength(r: number): string {
  const a = Math.abs(r);
  if (a >= 0.7) return 'сильная';
  if (a >= 0.4) return 'умеренная';
  if (a >= 0.2) return 'слабая';
  return 'нет связи';
}
