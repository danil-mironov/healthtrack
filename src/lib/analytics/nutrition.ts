import { addDays, dateRange, dayNum } from '@shared/time.ts';
import type { HealthData } from '../data/dataset.ts';
import { linearRegression, mean } from './stats.ts';

/** Days logging fewer calories than this are treated as incomplete. */
export const MIN_LOGGED_KCAL = 600;
const KCAL_PER_KG = 7700;

export interface NutritionSummary {
  days: number;
  loggedDays: number;
  coverage: number;
  kcal: number | null;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
  fiber: number | null;
  sugar: number | null;
  sodium: number | null;
  /** Share of energy from protein / fat / carbs, %. */
  split: { protein: number; fat: number; carbs: number } | null;
  proteinPerKg: number | null;
  energyBalance: number | null;
}

export function loggedDates(data: HealthData, from: string, to: string): string[] {
  return data
    .series('calories_in', from, to)
    .filter((p) => p.value >= MIN_LOGGED_KCAL)
    .map((p) => p.date);
}

export function summarizeNutrition(data: HealthData, from: string, to: string): NutritionSummary {
  const days = dayNum(to) - dayNum(from) + 1;
  const logged = loggedDates(data, from, to);
  const avgOn = (metric: string) => {
    const v = logged.map((d) => data.value(metric, d)).filter((x): x is number => x !== null);
    return v.length ? mean(v) : null;
  };
  const kcal = avgOn('calories_in');
  const protein = avgOn('protein');
  const fat = avgOn('fat');
  const carbs = avgOn('carbs');
  let split: NutritionSummary['split'] = null;
  if (protein !== null && fat !== null && carbs !== null) {
    const e = protein * 4 + fat * 9 + carbs * 4;
    if (e > 0) split = { protein: (protein * 4 * 100) / e, fat: (fat * 9 * 100) / e, carbs: (carbs * 4 * 100) / e };
  }
  const balance = logged.map((d) => data.value('energy_balance', d)).filter((x): x is number => x !== null);
  return {
    days,
    loggedDays: logged.length,
    coverage: days > 0 ? logged.length / days : 0,
    kcal,
    protein,
    fat,
    carbs,
    fiber: avgOn('fiber'),
    sugar: avgOn('sugar'),
    sodium: avgOn('sodium'),
    split,
    proteinPerKg: avgOn('protein_per_kg'),
    energyBalance: balance.length ? mean(balance) : null,
  };
}

export interface TdeeEstimate {
  tdee: number;
  intake: number;
  /** Trend weight change over the window, kg. */
  weightChange: number;
  windowDays: number;
  loggedDays: number;
  confidence: 'low' | 'medium' | 'high';
}

/**
 * Adaptive maintenance-calorie estimate (the MacroFactor idea): over the window,
 * energy in − energy stored = energy out. Stored energy ≈ weight trend × 7700 kcal/kg.
 */
export function adaptiveTdee(data: HealthData, end: string = data.today, windowDays = 28): TdeeEstimate | null {
  const from = addDays(end, -(windowDays - 1));
  const logged = loggedDates(data, from, end);
  if (logged.length < 10) return null;
  const inWindow = data.series('weight', from, end);
  if (inWindow.length < 4 || dayNum(inWindow.at(-1)!.date) - dayNum(inWindow[0].date) < 10) return null;
  // Regression over the weigh-ins themselves: unbiased for a steady trend (an EMA would lag
  // behind and understate the rate of change at the start of the series).
  const reg = linearRegression(
    inWindow.map((p) => dayNum(p.date)),
    inWindow.map((p) => p.value),
  );
  if (!reg) return null;
  const intake = mean(logged.map((d) => data.value('calories_in', d)!))!;
  const tdee = intake - reg.slope * KCAL_PER_KG;
  const coverage = logged.length / windowDays;
  const confidence = coverage >= 0.85 && inWindow.length >= 14 ? 'high' : coverage >= 0.6 && inWindow.length >= 7 ? 'medium' : 'low';
  return { tdee, intake, weightChange: reg.slope * (windowDays - 1), windowDays, loggedDays: logged.length, confidence };
}

/** A large gap vs the watch's estimate usually means the food diary misses meals. */
export function isTdeeSuspicious(t: TdeeEstimate, deviceEstimate: number | null): boolean {
  return deviceEstimate !== null && t.tdee < deviceEstimate * 0.75;
}

/** Lowest daily intake we ever suggest: resting metabolism (Mifflin–St Jeor), at least 1500/1200 kcal. */
export function calorieFloor(data: HealthData, weight: number | null): number {
  const female = data.profile.sex === 'female';
  const min = female ? 1200 : 1500;
  const height = data.profile.height_cm;
  const age = data.age();
  if (!weight || !height || age === null) return min;
  const bmr = 10 * weight + 6.25 * height - 5 * age + (female ? -161 : 5);
  return Math.max(min, Math.round(bmr / 50) * 50);
}

/** Calories that would produce `kgPerWeek` change from a maintenance estimate. */
export function caloriesForRate(tdee: number, kgPerWeek: number): number {
  return tdee + (kgPerWeek * KCAL_PER_KG) / 7;
}

export interface FoodStat {
  name: string;
  count: number;
  kcal: number;
  protein: number;
}

export function topFoods(data: HealthData, from: string, to: string, limit = 12): FoodStat[] {
  const map = new Map<string, FoodStat>();
  for (const f of data.food) {
    if (f.date < from || f.date > to || !f.food_name) continue;
    const s = map.get(f.food_name) ?? { name: f.food_name, count: 0, kcal: 0, protein: 0 };
    s.count++;
    s.kcal += f.kcal ?? 0;
    s.protein += f.protein_g ?? 0;
    map.set(f.food_name, s);
  }
  return [...map.values()].sort((a, b) => b.kcal - a.kcal).slice(0, limit);
}

export const MEAL_LABELS: Record<string, string> = {
  breakfast: 'Завтрак',
  lunch: 'Обед',
  dinner: 'Ужин',
  snack: 'Перекусы',
};

/** Average kcal per meal over days that have any food entries. */
export function mealSplit(data: HealthData, from: string, to: string): { meal: string; label: string; kcal: number }[] {
  const days = dateRange(from, to).filter((d) => data.foodByDate.has(d));
  if (!days.length) return [];
  const totals = new Map<string, number>();
  for (const d of days) {
    for (const f of data.foodByDate.get(d)!) {
      const key = f.meal && MEAL_LABELS[f.meal] ? f.meal : 'snack';
      totals.set(key, (totals.get(key) ?? 0) + (f.kcal ?? 0));
    }
  }
  return Object.keys(MEAL_LABELS).map((meal) => ({ meal, label: MEAL_LABELS[meal], kcal: (totals.get(meal) ?? 0) / days.length }));
}

/** Simple daily reference values for adults (WHO / EFSA). */
export const NUTRIENT_TARGETS = {
  fiberMin: 25,
  sugarMax: 50,
  sodiumMax: 2000,
  proteinPerKgMin: 1.6,
  proteinPerKgMax: 2.2,
};
