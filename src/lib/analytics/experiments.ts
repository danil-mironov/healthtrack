// Self-experiments (N-of-1): a rule kept for a few weeks ("no coffee after 2 pm") compared with
// the same number of days right before it. Overnight metrics answer for the day before (coffee
// on Monday shows in the night to Tuesday, stored on Tuesday), so they are shifted by a day.
// Days are not independent, so the interval and p-value are a guide rather than proof.

import { addDays, dateRange, dayNum } from '@shared/time.ts';
import type { HealthData } from '../data/dataset.ts';
import { metricMeta } from '../data/dataset.ts';
import type { Experiment } from '../data/types.ts';
import { fmtSigned } from '../format.ts';
import { mean, sd } from './stats.ts';

export interface ExperimentTemplate {
  key: string;
  title: string;
  hypothesis: string;
  metrics: string[];
  days: number;
}

export const EXPERIMENT_TEMPLATES: ExperimentTemplate[] = [
  {
    key: 'no_late_coffee',
    title: 'Без кофе после 14:00',
    hypothesis: 'Кофеин во второй половине дня мешает глубокому сну и восстановлению',
    metrics: ['sleep_hours', 'sleep_deep', 'hrv', 'resting_hr'],
    days: 14,
  },
  {
    key: 'early_bedtime',
    title: 'Отбой до 23:30',
    hypothesis: 'Ранний и постоянный отбой даёт больше сна и лучшее восстановление',
    metrics: ['sleep_hours', 'bedtime', 'hrv', 'resting_hr'],
    days: 14,
  },
  {
    key: 'no_alcohol',
    title: 'Без алкоголя',
    hypothesis: 'Даже небольшие дозы алкоголя снижают HRV и качество сна',
    metrics: ['hrv', 'resting_hr', 'sleep_deep', 'sleep_rem'],
    days: 21,
  },
  {
    key: 'early_dinner',
    title: 'Ужин за 3 часа до сна',
    hypothesis: 'Поздняя еда поднимает пульс ночью и мешает глубокому сну',
    metrics: ['resting_hr', 'hrv', 'sleep_deep', 'sleep_efficiency'],
    days: 14,
  },
  {
    key: 'no_screens',
    title: 'Без экранов за час до сна',
    hypothesis: 'Без телефона перед сном легче лечь раньше и спать дольше',
    metrics: ['bedtime', 'sleep_hours', 'sleep_efficiency', 'sleep_deep'],
    days: 14,
  },
  {
    key: 'steps_10k',
    title: '10 000+ шагов каждый день',
    hypothesis: 'Больше движения днём — лучше сон и самочувствие',
    metrics: ['sleep_hours', 'sleep_deep', 'resting_hr', 'mood'],
    days: 14,
  },
  {
    key: 'magnesium',
    title: 'Магний перед сном',
    hypothesis: 'Магний помогает расслабиться и спать глубже',
    metrics: ['sleep_deep', 'sleep_efficiency', 'sleep_hours', 'hrv'],
    days: 14,
  },
  {
    key: 'breathing',
    title: 'Дыхательные практики 10 минут',
    hypothesis: 'Медленное дыхание днём снижает стресс и повышает HRV',
    metrics: ['hrv', 'resting_hr', 'stress', 'sleep_hours'],
    days: 14,
  },
];

/** Metrics an experiment can track, in the order they are offered. */
export const EXPERIMENT_METRICS = [
  'sleep_hours',
  'sleep_deep',
  'sleep_rem',
  'sleep_efficiency',
  'bedtime',
  'waketime',
  'hrv',
  'resting_hr',
  'respiratory_rate',
  'steps',
  'active_energy',
  'exercise_min',
  'weight',
  'calories_in',
  'mood',
  'energy_level',
  'stress',
];

/** Measured overnight: the night after a day of the rule is stored on the next date. */
const OVERNIGHT = new Set([
  'sleep_hours',
  'sleep_deep',
  'sleep_rem',
  'sleep_core',
  'sleep_awake',
  'sleep_efficiency',
  'bedtime',
  'waketime',
  'hrv',
  'resting_hr',
  'respiratory_rate',
  'wrist_temp',
  'spo2',
]);

export const lagOf = (metric: string) => (OVERNIGHT.has(metric) ? 1 : 0);

export interface PhaseStats {
  n: number;
  mean: number | null;
  sd: number | null;
}

/** better/worse — a clear change in the metric's good/bad direction; changed — for metrics without one. */
export type Verdict = 'better' | 'worse' | 'changed' | 'none' | 'insufficient';

export interface MetricComparison {
  metric: string;
  before: PhaseStats;
  during: PhaseStats;
  /** during − before */
  diff: number | null;
  pct: number | null;
  /** 95 % bootstrap interval of the difference. */
  ci: [number, number] | null;
  /** Two-sided permutation test. */
  p: number | null;
  /** Hedges' g. */
  g: number | null;
  verdict: Verdict;
}

export type ExperimentState = 'planned' | 'running' | 'done';

export interface ExperimentAnalysis {
  state: ExperimentState;
  length: number;
  /** Days of the rule so far, 1-based and capped at the length. */
  day: number;
  baseline: { from: string; to: string };
  rule: { from: string; to: string };
  skipped: number;
  results: MetricComparison[];
}

/** Each phase needs this many days with data for a comparison. */
export const MIN_DAYS = 4;
const RESAMPLES = 2000;

export function experimentState(e: Experiment, today: string): ExperimentState {
  if (today < e.start_date) return 'planned';
  return e.status !== 'active' || e.end_date < today ? 'done' : 'running';
}

export const experimentLength = (e: Pick<Experiment, 'start_date' | 'end_date'>) => dayNum(e.end_date) - dayNum(e.start_date) + 1;

/** Deterministic random numbers, so the interval does not jump on every render. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const phase = (xs: number[]): PhaseStats => ({ n: xs.length, mean: mean(xs), sd: sd(xs) });

function resampledMean(xs: number[], rand: () => number): number {
  let total = 0;
  for (let i = 0; i < xs.length; i++) total += xs[Math.floor(rand() * xs.length)];
  return total / xs.length;
}

/** Compares two samples; `better` is the metric's good direction, if it has one. */
export function compareSamples(before: number[], during: number[], better: 'up' | 'down' | undefined, seed = 1): Omit<MetricComparison, 'metric'> {
  const b = phase(before);
  const d = phase(during);
  const diff = b.mean !== null && d.mean !== null ? d.mean - b.mean : null;
  const pct = diff !== null && b.mean ? (diff / Math.abs(b.mean)) * 100 : null;
  if (diff === null || before.length < MIN_DAYS || during.length < MIN_DAYS) {
    return { before: b, during: d, diff, pct, ci: null, p: null, g: null, verdict: 'insufficient' };
  }
  const rand = mulberry32(seed);
  const boots: number[] = [];
  for (let i = 0; i < RESAMPLES; i++) boots.push(resampledMean(during, rand) - resampledMean(before, rand));
  boots.sort((x, y) => x - y);
  const ci: [number, number] = [boots[Math.floor(0.025 * RESAMPLES)], boots[Math.ceil(0.975 * RESAMPLES) - 1]];

  const pooled = [...before, ...during];
  const sumAll = pooled.reduce((x, v) => x + v, 0);
  let extreme = 0;
  for (let i = 0; i < RESAMPLES; i++) {
    // Partial Fisher–Yates: the first `during.length` items become the "rule" group
    for (let j = 0; j < during.length; j++) {
      const k = j + Math.floor(rand() * (pooled.length - j));
      [pooled[j], pooled[k]] = [pooled[k], pooled[j]];
    }
    let sumRule = 0;
    for (let j = 0; j < during.length; j++) sumRule += pooled[j];
    const permDiff = sumRule / during.length - (sumAll - sumRule) / before.length;
    if (Math.abs(permDiff) >= Math.abs(diff) - 1e-12) extreme++;
  }
  const p = (extreme + 1) / (RESAMPLES + 1);

  const n1 = before.length;
  const n2 = during.length;
  const pooledSd = Math.sqrt(((n1 - 1) * (b.sd ?? 0) ** 2 + (n2 - 1) * (d.sd ?? 0) ** 2) / (n1 + n2 - 2));
  const g = pooledSd > 0 ? (diff / pooledSd) * (1 - 3 / (4 * (n1 + n2) - 9)) : 0;

  const clear = (ci[0] > 0 || ci[1] < 0) && Math.abs(g) >= 0.2;
  const verdict: Verdict = !clear ? 'none' : !better ? 'changed' : diff > 0 === (better === 'up') ? 'better' : 'worse';
  return { before: b, during: d, diff, pct, ci, p, g, verdict };
}

function outcomes(data: HealthData, metric: string, from: string, to: string, skip: ReadonlySet<string>): number[] {
  if (from > to) return [];
  const lag = lagOf(metric);
  const out: number[] = [];
  for (const day of dateRange(from, to)) {
    if (skip.has(day)) continue;
    const v = data.value(metric, addDays(day, lag));
    if (v !== null) out.push(v);
  }
  return out;
}

export function analyzeExperiment(data: HealthData, e: Experiment, today: string = data.today): ExperimentAnalysis {
  const length = experimentLength(e);
  const state = experimentState(e, today);
  const baseline = { from: addDays(e.start_date, -length), to: addDays(e.start_date, -1) };
  const rule = { from: e.start_date, to: e.end_date < today ? e.end_date : today };
  const skip = new Set(e.skip_dates);
  const results = e.metrics.map((metric) => ({
    metric,
    ...compareSamples(outcomes(data, metric, baseline.from, baseline.to, new Set()), outcomes(data, metric, rule.from, rule.to, skip), metricMeta(metric).better, hash(`${e.id}|${metric}`)),
  }));
  const day = state === 'planned' ? 0 : Math.min(length, dayNum(rule.to) - dayNum(e.start_date) + 1);
  return { state, length, day, baseline, rule, skipped: e.skip_dates.filter((d) => d >= rule.from && d <= rule.to).length, results };
}

/** "+23 мин", "+5 мс", "−2 уд/мин" */
export function formatDiff(metric: string, diff: number): string {
  const meta = metricMeta(metric);
  if (meta.format === 'hours' || meta.format === 'clock') return `${fmtSigned(diff * 60)} мин`;
  return `${fmtSigned(diff, meta.decimals)}${meta.unitLabel ? ` ${meta.unitLabel}` : ''}`;
}

/** Labels read inside a sentence: "сон", "вариабельность пульса (HRV)", but "REM-сон". */
export function inlineLabel(metric: string): string {
  const label = metricMeta(metric).label;
  return label.length > 1 && label[1] === label[1].toLowerCase() ? label[0].toLowerCase() + label.slice(1) : label;
}

/** "Лучше: сон +23 мин. Хуже: пульс в покое +2 уд/мин. Без заметной разницы: HRV." */
export function summarize(a: ExperimentAnalysis): string {
  const group = (v: Verdict[]) => a.results.filter((r) => v.includes(r.verdict));
  const list = (rs: MetricComparison[], withDiff = true) => rs.map((r) => (withDiff ? `${inlineLabel(r.metric)} ${formatDiff(r.metric, r.diff!)}` : inlineLabel(r.metric))).join(', ');
  const parts: string[] = [];
  const better = group(['better']);
  const worse = group(['worse']);
  const changed = group(['changed']);
  const none = group(['none']);
  if (better.length) parts.push(`Лучше: ${list(better)}.`);
  if (worse.length) parts.push(`Хуже: ${list(worse)}.`);
  if (changed.length) parts.push(`Изменилось: ${list(changed)}.`);
  if (none.length) parts.push(`Без заметной разницы: ${list(none, false)}.`);
  if (!parts.length) return 'Пока мало данных для сравнения: нужно хотя бы 4 дня с данными в каждом периоде.';
  return parts.join(' ');
}
