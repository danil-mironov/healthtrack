import { addDays, dayNum } from '@shared/time.ts';
import type { HealthData } from '../data/dataset.ts';
import { ema, linearRegression, type Point } from './stats.ts';

/** Half-life of the weight trend (≈ the classic Hacker's Diet 10 % smoothing). */
export const WEIGHT_TREND_HALF_LIFE = 7;

export interface WeightAnalysis {
  raw: Point[];
  trend: Point[];
  current: number | null;
  latest: Point | null;
  /** kg per week (negative = losing), from the trend over the last 28 days. */
  weeklyRate: number | null;
  /** Rate relative to body weight, % per week. */
  weeklyRatePct: number | null;
  change30: number | null;
  goal: number | null;
  projection: { date: string; days: number } | null;
  bmi: number | null;
  bodyFat: Point | null;
  leanMass: Point | null;
}

export function weightTrend(points: readonly Point[]): Point[] {
  return ema(points, WEIGHT_TREND_HALF_LIFE, dayNum);
}

export function trendAt(trend: readonly Point[], date: string): number | null {
  let v: number | null = null;
  for (const p of trend) {
    if (p.date > date) break;
    v = p.value;
  }
  return v;
}

export function analyzeWeight(data: HealthData): WeightAnalysis {
  const raw = data.series('weight');
  const trend = weightTrend(raw);
  const latest = raw.at(-1) ?? null;
  const current = trend.at(-1)?.value ?? null;
  const goal = data.profile.goal_weight_kg;

  let weeklyRate: number | null = null;
  if (trend.length >= 3) {
    const end = trend.at(-1)!.date;
    const recent = trend.filter((p) => p.date >= addDays(end, -27));
    const span = recent.length ? dayNum(recent.at(-1)!.date) - dayNum(recent[0].date) : 0;
    if (recent.length >= 3 && span >= 6) {
      const reg = linearRegression(
        recent.map((p) => dayNum(p.date)),
        recent.map((p) => p.value),
      );
      if (reg) weeklyRate = reg.slope * 7;
    }
  }

  let change30: number | null = null;
  if (current !== null && trend.length > 1) {
    const before = trendAt(trend, addDays(trend.at(-1)!.date, -30));
    if (before !== null) change30 = current - before;
  }

  let projection: WeightAnalysis['projection'] = null;
  if (goal && current !== null && weeklyRate !== null && Math.abs(weeklyRate) >= 0.05) {
    const remaining = goal - current;
    if (Math.abs(remaining) < 0.3) projection = { date: data.today, days: 0 };
    else if (Math.sign(remaining) === Math.sign(weeklyRate)) {
      const days = Math.round((remaining / weeklyRate) * 7);
      if (days <= 730) projection = { date: addDays(data.today, days), days };
    }
  }

  const height = data.profile.height_cm ?? data.latest('height')?.value ?? null;
  const bmi = current !== null && height ? current / (height / 100) ** 2 : (data.latest('bmi')?.value ?? null);

  return {
    raw,
    trend,
    current,
    latest,
    weeklyRate,
    weeklyRatePct: weeklyRate !== null && current ? (weeklyRate / current) * 100 : null,
    change30,
    goal,
    projection,
    bmi,
    bodyFat: data.latest('body_fat'),
    leanMass: data.latest('lean_mass'),
  };
}

export function bmiCategory(bmi: number): { label: string; tone: 'good' | 'warning' | 'serious' } {
  if (bmi < 18.5) return { label: 'Недостаточный вес', tone: 'warning' };
  if (bmi < 25) return { label: 'Норма', tone: 'good' };
  if (bmi < 30) return { label: 'Избыточный вес', tone: 'warning' };
  return { label: 'Ожирение', tone: 'serious' };
}
