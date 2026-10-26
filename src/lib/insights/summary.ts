// Compact, numbers-only snapshot of the user's recent data for the AI coach. Raw samples never
// leave the browser — only these aggregates are sent to the ai-coach Edge Function.

import { addDays } from '@shared/time.ts';
import type { HealthData } from '../data/dataset.ts';
import { discoverCorrelations } from '../analytics/correlations.ts';
import { readiness, vo2maxLevel } from '../analytics/heart.ts';
import { evaluateNorms, isDeviation } from '../analytics/norms.ts';
import { lastDays } from '../analytics/period.ts';
import { adaptiveTdee, summarizeNutrition } from '../analytics/nutrition.ts';
import { summarizeSleep } from '../analytics/sleep.ts';
import { acwr, exerciseSummaries, muscleWeeklySets, personalRecords } from '../analytics/training.ts';
import { analyzeWeight } from '../analytics/weight.ts';
import { fmtClock } from '../format.ts';
import type { Insight } from './engine.ts';

const r1 = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

function windowStats(data: HealthData, from: string, to: string) {
  const sleep = summarizeSleep(data, from, to);
  const food = summarizeNutrition(data, from, to);
  return {
    steps_avg: r1(data.avg('steps', from, to), 0),
    active_kcal_avg: r1(data.avg('active_energy', from, to), 0),
    exercise_min_total: r1(data.total('exercise_min', from, to), 0),
    resting_hr_avg: r1(data.avg('resting_hr', from, to)),
    hrv_avg_ms: r1(data.avg('hrv', from, to)),
    sleep_avg_h: r1(sleep.avgAsleepMin === null ? null : sleep.avgAsleepMin / 60, 2),
    sleep_score_avg: r1(sleep.avgScore, 0),
    bedtime_avg: sleep.avgBedtime === null ? null : fmtClock(sleep.avgBedtime),
    bedtime_sd_min: r1(sleep.bedtimeSdMin, 0),
    deep_sleep_pct: r1(sleep.stagePct?.deep),
    rem_sleep_pct: r1(sleep.stagePct?.rem),
    workouts: data.workoutsBetween(from, to).length,
    workout_minutes: r1(data.total('workout_min', from, to), 0),
    strength_sets: data.setsBetween(from, to).filter((s) => s.set_type !== 'warmup').length,
    kcal_in_avg: r1(food.kcal, 0),
    protein_g_avg: r1(food.protein, 0),
    protein_per_kg: r1(food.proteinPerKg, 2),
    food_log_coverage_pct: r1(food.coverage * 100, 0),
    daylight_min_avg: r1(data.avg('daylight_min', from, to), 0),
  };
}

export function buildCoachSummary(data: HealthData, insights: Insight[]) {
  const today = data.today;
  const weight = analyzeWeight(data);
  const ready = readiness(data, today);
  const vo2 = data.latest('vo2max');
  const tdee = adaptiveTdee(data, today);
  const load = acwr(data, today);
  const from28 = addDays(today, -27);
  return {
    date: today,
    profile: {
      age: data.age(),
      sex: data.profile.sex,
      height_cm: data.profile.height_cm,
      goals: {
        weight_kg: data.profile.goal_weight_kg,
        steps: data.profile.goal_steps,
        sleep_h: data.profile.goal_sleep_hours,
        workouts_per_week: data.profile.goal_workouts_per_week,
        kcal: data.profile.goal_kcal,
        protein_g: data.profile.goal_protein_g,
      },
    },
    last_7_days: windowStats(data, addDays(today, -6), today),
    previous_28_days: windowStats(data, addDays(today, -34), addDays(today, -7)),
    weight: {
      trend_kg: r1(weight.current, 2),
      weekly_rate_kg: r1(weight.weeklyRate, 2),
      body_fat_pct: r1(weight.bodyFat?.value),
      bmi: r1(weight.bmi),
      projected_goal_date: weight.projection?.date ?? null,
    },
    readiness_today: ready ? { score: ready.score, components: ready.components.map((c) => ({ factor: c.label, score: Math.round(c.score), detail: c.detail })) } : null,
    vo2max: vo2 ? { value: r1(vo2.value), level: vo2maxLevel(vo2.value, data.age(), data.profile.sex).label } : null,
    nutrition_tdee: tdee ? { tdee_kcal: r1(tdee.tdee, 0), intake_kcal: r1(tdee.intake, 0), confidence: tdee.confidence, device_estimate_kcal: r1(data.avg('energy_out', from28, today), 0) } : null,
    training: {
      acute_chronic_ratio: r1(load?.ratio, 2),
      sets_per_week_by_muscle: Object.fromEntries(muscleWeeklySets(data, from28, today).map((m) => [m.label, r1(m.setsPerWeek)])),
      recent_prs: personalRecords(data, addDays(today, -27), today)
        .slice(0, 5)
        .map((p) => `${p.exercise}: ${p.weight} кг × ${p.reps}`),
      plateaus: exerciseSummaries(data, addDays(today, -41), today)
        .filter((e) => e.plateau)
        .map((e) => e.name)
        .slice(0, 5),
    },
    outside_reference_ranges_30d: evaluateNorms(data, lastDays(today, 30))
      .results.filter((r) => isDeviation(r.zone.tone) && !r.unreliable)
      .map((r) => ({ metric: r.label, value: `${r.display} ${r.unit}`.trim(), status: r.zone.label, reference: r.reference })),
    rule_based_insights: insights.slice(0, 12).map((i) => ({ severity: i.severity, title: i.title, text: i.text })),
    correlations: discoverCorrelations(data, addDays(today, -179), today, 0.3, 25)
      .slice(0, 4)
      .map((c) => ({ finding: c.text, r: r1(c.r, 2), days: c.n })),
  };
}
