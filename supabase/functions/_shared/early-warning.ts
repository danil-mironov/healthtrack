// Early signs of illness or accumulated fatigue in overnight metrics, each compared with the
// person's own recent norm (the approach of Oura, WHOOP and the smartwatch studies of
// Mishra et al. 2020 and Natarajan et al. 2020): resting heart rate and breathing go up,
// HRV goes down, wrist temperature rises before the first symptoms.
//
// Used by the ingest function (the morning notification of the iPhone app) and by the web app
// (Heart page). Values are keyed by the local date of waking, which is how nightly HealthKit
// metrics are stored.

import { addDays } from './time.ts';

export type SignalMetric = 'hrv' | 'resting_hr' | 'respiratory_rate' | 'wrist_temp' | 'spo2';

export const SIGNAL_METRICS: SignalMetric[] = ['resting_hr', 'hrv', 'respiratory_rate', 'wrist_temp', 'spo2'];

/** Daily values per metric keyed by date (YYYY-MM-DD). */
export type NightlySeries = Partial<Record<SignalMetric, ReadonlyMap<string, number>>>;

interface MetricRule {
  label: string;
  /** Which way a deviation is a warning sign. */
  bad: 'up' | 'down';
  /** Lower limit of the baseline spread, in the metric's unit. */
  floor: number;
  /** Deviation in the bad direction for level 1 and level 2. */
  thresholds: (spread: number) => [number, number];
}

const RULES: Record<SignalMetric, MetricRule> = {
  resting_hr: { label: 'Пульс в покое', bad: 'up', floor: 1.5, thresholds: (s) => [Math.max(1.5 * s, 3), Math.max(2.5 * s, 6)] },
  hrv: { label: 'Вариабельность пульса', bad: 'down', floor: 3, thresholds: (s) => [1.5 * s, 2.5 * s] },
  respiratory_rate: { label: 'Частота дыхания', bad: 'up', floor: 0.4, thresholds: (s) => [Math.max(1.5 * s, 0.8), Math.max(2.5 * s, 1.5)] },
  wrist_temp: { label: 'Температура запястья', bad: 'up', floor: 0.15, thresholds: () => [0.5, 1] },
  spo2: { label: 'Кислород в крови', bad: 'down', floor: 0.5, thresholds: () => [1.5, 3] },
};

/** The norm is the two months before the night, leaving out the two nights just before it. */
export const BASELINE_DAYS = 60;
const BASELINE_GAP = 3;
const BASELINE_MIN = 14;

export interface Signal {
  metric: SignalMetric;
  label: string;
  value: number;
  /** Median of the personal norm. */
  baseline: number;
  /** Robust spread of the norm (1.4826 × MAD, never below the metric's floor). */
  spread: number;
  delta: number;
  /** delta / spread, signed. */
  z: number;
  /** 0 — within the norm, 1 — notable, 2 — strong deviation in the bad direction. */
  level: 0 | 1 | 2;
  /** "+6 уд/мин", "−28 %", "+0,7 °C". */
  change: string;
}

export type SignalKind = 'illness' | 'temperature' | 'overload' | 'strain';

export interface Assessment {
  date: string;
  /** warning — worth a notification; watch — shown in the app only. */
  level: 'none' | 'watch' | 'warning';
  kind: SignalKind | null;
  signals: Signal[];
  title: string;
  body: string;
  advice: string[];
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const num = (v: number, decimals: number) => Math.abs(v).toFixed(decimals).replace('.', ',');
const signed = (v: number, decimals: number) => `${v >= 0 ? '+' : '−'}${num(v, decimals)}`;

function changeText(metric: SignalMetric, delta: number, baseline: number): string {
  switch (metric) {
    case 'hrv':
      return `${signed(baseline ? (delta / baseline) * 100 : 0, 0)} %`;
    case 'resting_hr':
      return `${signed(delta, 0)} уд/мин`;
    case 'respiratory_rate':
      return `${signed(delta, 1)} вдоха/мин`;
    case 'wrist_temp':
      return `${signed(delta, 1)} °C`;
    case 'spo2':
      return `${signed(delta, 1)} п. п.`;
  }
}

/** Every metric measured on `date`, compared with its personal norm. */
export function nightSignals(series: NightlySeries, date: string): Signal[] {
  const out: Signal[] = [];
  for (const metric of SIGNAL_METRICS) {
    const values = series[metric];
    const value = values?.get(date);
    if (!values || value === undefined) continue;
    const base: number[] = [];
    for (let i = BASELINE_GAP; i < BASELINE_DAYS + BASELINE_GAP; i++) {
      const v = values.get(addDays(date, -i));
      if (v !== undefined) base.push(v);
    }
    if (base.length < BASELINE_MIN) continue;
    const rule = RULES[metric];
    const mid = median(base);
    const spread = Math.max(1.4826 * median(base.map((v) => Math.abs(v - mid))), rule.floor);
    const delta = value - mid;
    const bad = rule.bad === 'up' ? delta : -delta;
    const [t1, t2] = rule.thresholds(spread);
    out.push({
      metric,
      label: rule.label,
      value,
      baseline: mid,
      spread,
      delta,
      z: delta / spread,
      level: bad >= t2 ? 2 : bad >= t1 ? 1 : 0,
      change: changeText(metric, delta, mid),
    });
  }
  return out;
}

const describe = (signals: Signal[]) =>
  signals
    .filter((s) => s.level > 0)
    .map((s) => `${s.metric === 'hrv' ? 'HRV' : s.label.toLowerCase()} ${s.change}`)
    .join(', ');

export interface AssessOptions {
  /** Training load of the last 7 days relative to the usual week (28 days), if known. */
  loadRatio?: number | null;
}

/** A night with HRV well below the norm or resting heart rate well above it. */
function strained(night: Signal[]): boolean | null {
  const hrv = night.find((s) => s.metric === 'hrv');
  const rhr = night.find((s) => s.metric === 'resting_hr');
  if (!hrv || !rhr) return null;
  return hrv.z <= -1 || rhr.z >= 1.5;
}

/**
 * The morning verdict for the night that ended on `date`; null until that night has
 * heart rate or HRV data with a norm to compare against.
 *
 * Thresholds were tuned on two seasons of Apple Watch data so that notifications stay rare:
 * an illness needs a breathing or temperature sign plus a heart sign with a combined weight
 * of 3 or more; a run of poor recovery needs 3 of the last 4 nights.
 */
export function assessNight(series: NightlySeries, date: string, options: AssessOptions = {}): Assessment | null {
  const signals = nightSignals(series, date);
  if (!signals.some((s) => s.metric === 'resting_hr' || s.metric === 'hrv')) return null;
  const lv = (m: SignalMetric) => signals.find((s) => s.metric === m)?.level ?? 0;
  const [rhr, hrv, resp, temp] = [lv('resting_hr'), lv('hrv'), lv('respiratory_rate'), lv('wrist_temp')];
  const result = (level: Assessment['level'], kind: SignalKind | null, title: string, body: string, advice: string[]): Assessment => ({
    date,
    level,
    kind,
    signals,
    title,
    body,
    advice,
  });

  if ((temp || resp) && (rhr || hrv)) {
    const strong = temp + resp + rhr + hrv >= 3;
    return result(
      strong ? 'warning' : 'watch',
      'illness',
      strong ? 'Похоже, организм с чем-то борется' : 'Возможно, начинается простуда',
      `${capitalize(describe(signals))} к вашей норме. ${strong ? 'Так часто начинается простуда: сегодня лучше без интенсивных тренировок, больше сна и воды.' : 'Отклонения небольшие — понаблюдайте за самочувствием и не перегружайтесь.'}`,
      [
        'Отмените интенсивные тренировки на 1–2 дня; лёгкая прогулка допустима',
        'Сон 8+ часов, больше воды, без алкоголя',
        'Появились температура, кашель или боль в горле — отдыхайте; при ухудшении обратитесь к врачу',
      ],
    );
  }
  if (temp === 2) {
    const t = signals.find((s) => s.metric === 'wrist_temp')!;
    return result(
      'warning',
      'temperature',
      'Температура запястья заметно выше нормы',
      `${t.change} к вашей норме. Если чувствуете недомогание — отдохните. Без симптомов так бывает после алкоголя, поздней еды или в жаркой спальне.`,
      ['Прислушайтесь к самочувствию и при недомогании отмените тяжёлую тренировку', 'Проверьте, не было ли накануне алкоголя, поздней еды или жары в спальне'],
    );
  }

  // Poor recovery for several nights: accumulated fatigue, stress, alcohol, little sleep
  const nights = [0, 1, 2, 3].map((i) => (i ? nightSignals(series, addDays(date, -i)) : signals));
  const flags = nights.map(strained);
  const known = flags.filter((f) => f !== null);
  if (flags[0] && known.length >= 3 && known.filter(Boolean).length >= 3) {
    const avg = (m: SignalMetric) => {
      const values = nights.flatMap((n) => n.filter((s) => s.metric === m));
      return changeText(m, values.reduce((a, s) => a + s.delta, 0) / values.length, values[0].baseline);
    };
    const load = options.loadRatio && options.loadRatio >= 1.3 ? ` Нагрузка за неделю в ${num(options.loadRatio, 1)} раза выше обычной.` : '';
    return result(
      'warning',
      'overload',
      'Восстановление хуже обычного несколько ночей подряд',
      `В среднем за 4 ночи HRV ${avg('hrv')}, пульс покоя ${avg('resting_hr')} к вашей норме.${load} Частые причины: тренировки без отдыха, стресс, алкоголь, недосып. Сделайте 1–2 лёгких дня.`,
      [
        '1–2 дня отдыха или лёгкой активности: прогулка, растяжка',
        'На этой неделе снизьте объём тренировок на 30–40 %',
        'Сон 8+ часов, без алкоголя и поздних ужинов',
      ],
    );
  }

  if ((hrv && rhr) || hrv === 2 || rhr === 2) {
    return result(
      'watch',
      'strain',
      'Организм в напряжении',
      `${capitalize(describe(signals))} к вашей норме. Частые причины: алкоголь, поздний ужин, стресс, тяжёлая тренировка накануне, недосып.`,
      ['Сегодня — умеренная нагрузка вместо интенсивной', 'Если завтра будет так же — сделайте день отдыха'],
    );
  }
  return result('none', null, 'Показатели в пределах вашей нормы', '', []);
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export interface SignalEpisode {
  from: string;
  to: string;
  kind: SignalKind;
  level: 'watch' | 'warning';
  title: string;
}

/** Days with signals grouped into episodes: the same kind with gaps of at most two days. */
export function signalEpisodes(series: NightlySeries, dates: readonly string[]): SignalEpisode[] {
  const out: SignalEpisode[] = [];
  for (const date of dates) {
    const a = assessNight(series, date);
    if (!a || a.level === 'none' || !a.kind) continue;
    const last = out.at(-1);
    if (last && last.kind === a.kind && addDays(last.to, 3) >= date) {
      last.to = date;
      if (a.level === 'warning') last.level = 'warning';
    } else {
      out.push({ from: date, to: date, kind: a.kind, level: a.level, title: a.title });
    }
  }
  return out;
}
