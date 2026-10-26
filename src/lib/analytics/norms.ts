// Reference ranges ("нормы") for key metrics and what to do when a value falls outside them.
// Population ranges depend on age and sex from the profile and cite their source. HRV has no
// reliable population norms for Apple Watch (SDNN), so it is compared with the user's own past.
// Ranges for healthy adults, not a diagnosis.

import { addDays } from '@shared/time.ts';
import type { HealthData } from '../data/dataset.ts';
import { fmt, fmtClock, fmtDate, fmtDuration, plural } from '../format.ts';
import { vo2maxLevel } from './heart.ts';
import { loggedDates, summarizeNutrition, type NutritionSummary } from './nutrition.ts';
import type { DateRange } from './period.ts';
import { STAGE_NORMS, summarizeSleep, type SleepSummary } from './sleep.ts';
import { mean, normalCdf, sd } from './stats.ts';

/** good/normal/neutral are within the norm; mild/bad/severe are deviations of growing weight. */
export type ZoneTone = 'good' | 'normal' | 'neutral' | 'mild' | 'bad' | 'severe';

export interface Zone {
  /** Upper bound of the zone (exclusive); the last zone is open-ended. */
  below: number;
  label: string;
  tone: ZoneTone;
}

export type NormGroup = 'heart' | 'sleep' | 'activity' | 'body' | 'nutrition' | 'hearing' | 'mobility';

export const NORM_GROUPS: { key: NormGroup; label: string }[] = [
  { key: 'heart', label: 'Сердце и выносливость' },
  { key: 'sleep', label: 'Сон и дыхание' },
  { key: 'activity', label: 'Активность' },
  { key: 'body', label: 'Состав тела' },
  { key: 'nutrition', label: 'Питание' },
  { key: 'hearing', label: 'Слух' },
  { key: 'mobility', label: 'Походка' },
];

export interface NormResult {
  key: string;
  group: NormGroup;
  label: string;
  value: number;
  /** The value formatted for display, without the unit. */
  display: string;
  unit: string;
  /** What the value is: "среднее по 28 дням", "последняя оценка — 19 окт". */
  basis: string;
  zones: Zone[];
  zone: Zone;
  /** Visible part of the scale. */
  scale: [number, number];
  tickDecimals: number;
  reference: string;
  source: string;
  note?: string;
  /** Concrete steps towards the normal range. */
  tips: string[];
  link?: string;
  /** The data look incomplete: shown, but counted neither as normal nor as a deviation. */
  unreliable?: boolean;
}

export interface MissingNorm {
  key: string;
  group: NormGroup;
  label: string;
  hint: string;
}

export interface NormsReport {
  results: NormResult[];
  missing: MissingNorm[];
  age: number | null;
  sex: 'male' | 'female' | null;
}

export const isDeviation = (tone: ZoneTone) => tone === 'mild' || tone === 'bad' || tone === 'severe';

const SEVERITY: Record<ZoneTone, number> = { severe: 3, bad: 2, mild: 1, neutral: 0, normal: 0, good: 0 };

/** Deviations first, the most serious on top; then catalog order. */
export function byPriority(a: NormResult, b: NormResult): number {
  return SEVERITY[b.zone.tone] - SEVERITY[a.zone.tone] || ORDER.get(a.key)! - ORDER.get(b.key)!;
}

export function zoneOf(zones: readonly Zone[], value: number): Zone {
  return zones.find((z) => value < z.below) ?? zones[zones.length - 1];
}

const zone = (below: number, label: string, tone: ZoneTone): Zone => ({ below, label, tone });

interface Ctx {
  data: HealthData;
  range: DateRange;
  age: number | null;
  sex: 'male' | 'female' | null;
  sleep: SleepSummary;
  food: NutritionSummary;
  /** The diary covers clearly less food than the watch says is burned. */
  foodIncomplete: boolean;
  weight: number | null;
  height: number | null;
  strengthPerWeek: number | null;
  workoutsPerWeek: number;
}

type Evaluated = Omit<NormResult, 'key' | 'group' | 'label' | 'zone' | 'tickDecimals' | 'tips'> & {
  tickDecimals?: number;
  tips: (zone: Zone) => string[];
};

interface NormDef {
  key: string;
  group: NormGroup;
  label: string;
  /** How to get the data; norms without a hint are not listed when there is no data. */
  missing?: string;
  missingLabel?: string;
  evaluate: (c: Ctx) => Evaluated | null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const days = (n: number) => `${n} ${plural(n, 'дню', 'дням', 'дням')}`;
const nights = (n: number) => `${n} ${plural(n, 'ночи', 'ночам', 'ночам')}`;

function periodAvg(c: Ctx, metric: string, min = 3): { value: number; n: number } | null {
  const s = c.data.series(metric, c.range.from, c.range.to);
  return s.length >= min ? { value: mean(s.map((p) => p.value))!, n: s.length } : null;
}

/** Body measurements: the mean of the last two weeks up to `to`, else the latest reading. */
function recentReading(data: HealthData, to: string, metric: string, maxAgeDays = 60): { value: number; basis: string } | null {
  const s = data.series(metric, addDays(to, -13), to);
  if (s.length > 1) return { value: mean(s.map((p) => p.value))!, basis: `среднее по ${s.length} ${plural(s.length, 'замеру', 'замерам', 'замерам')} за 2 недели` };
  const last = data.latest(metric, to, maxAgeDays);
  return last ? { value: last.value, basis: `замер ${fmtDate(last.date)}` } : null;
}

/** Mean of a diary metric over the days with a filled-in diary. */
function foodAvg(c: Ctx, metric: string): number | null {
  const v = loggedDates(c.data, c.range.from, c.range.to)
    .map((d) => c.data.value(metric, d))
    .filter((x): x is number => x !== null);
  return v.length >= 3 ? mean(v) : null;
}

const people = (c: Ctx) => (c.sex === 'female' ? 'женщин' : c.sex === 'male' ? 'мужчин' : 'взрослых');

const STRENGTH = new Set(['strength', 'functional_strength', 'core']);

function makeCtx(data: HealthData, range: DateRange): Ctx {
  const weeks = Math.max(1, range.days / 7);
  let strengthPerWeek: number | null = null;
  if (data.workouts.length) {
    const strengthDays = new Set(data.workoutsBetween(range.from, range.to).filter((w) => STRENGTH.has(w.activity_type)).map((w) => w.date));
    for (const s of data.setsBetween(range.from, range.to)) strengthDays.add(s.date);
    strengthPerWeek = strengthDays.size / weeks;
  }
  const food = summarizeNutrition(data, range.from, range.to);
  const burned = mean(loggedDates(data, range.from, range.to).map((d) => data.value('energy_out', d)).filter((x): x is number => x !== null));
  return {
    data,
    range,
    age: data.age(),
    sex: data.profile.sex,
    sleep: summarizeSleep(data, range.from, range.to),
    food,
    foodIncomplete: food.kcal !== null && burned !== null && food.kcal < burned * 0.65,
    weight: recentReading(data, range.to, 'weight', 90)?.value ?? null,
    height: data.profile.height_cm ?? data.latest('height')?.value ?? null,
    strengthPerWeek,
    workoutsPerWeek: data.workoutsBetween(range.from, range.to).filter((w) => (w.duration_min ?? 0) >= 20).length / weeks,
  };
}

const deviates = (z: Zone) => isDeviation(z.tone);

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

const BP_TIPS = [
  'Соль — до 5 г в день: больше всего её в колбасе, сыре, хлебе, соусах и готовой еде',
  'Аэробная активность 150+ минут в неделю снижает давление в среднем на 5–8 мм рт. ст.',
  'Меньше алкоголя; при лишнем весе каждый сброшенный килограмм снижает давление примерно на 1 мм рт. ст.',
  'Измеряйте правильно: сидя, после 5 минут покоя, дважды с перерывом в минуту, утром и вечером в течение недели',
  'Дома стабильно от 135/85 — повод показаться терапевту',
];

const NORMS: NormDef[] = [
  // ---------- Heart ----------
  {
    key: 'resting_hr',
    group: 'heart',
    label: 'Пульс в покое',
    missing: 'Apple Watch считает пульс покоя сама — носите часы весь день',
    evaluate: (c) => {
      const a = periodAvg(c, 'resting_hr');
      if (!a) return null;
      return {
        value: a.value,
        display: fmt(a.value),
        unit: 'уд/мин',
        basis: `среднее по ${days(a.n)}`,
        zones: [zone(40, 'Очень низкий', 'neutral'), zone(60, 'Отличный', 'good'), zone(80, 'Норма', 'normal'), zone(100, 'Выше оптимального', 'mild'), zone(Infinity, 'Высокий', 'severe')],
        scale: [35, 110],
        reference: 'Для взрослых — 60–80 уд/мин (классическая граница нормы — 100), у тренированных людей — 40–60',
        source: 'AHA; Jensen et al., Heart 2013',
        tips: (z) =>
          z.tone === 'neutral'
            ? ['У тренированных людей это нормально. Если бывают головокружение, слабость или обмороки — покажитесь кардиологу']
            : deviates(z)
              ? [
                  'Аэробные тренировки в зоне 2 (150+ минут в неделю) — за 2–3 месяца пульс покоя обычно снижается на несколько ударов',
                  'Недосып, кофеин, алкоголь и стресс поднимают пульс покоя — проверьте, что из этого про вас',
                  ...(z.tone === 'severe' ? ['Пульс покоя стабильно выше 100 — повод обратиться к врачу'] : []),
                ]
              : [],
        link: '/heart',
      };
    },
  },
  {
    key: 'hrv',
    group: 'heart',
    label: 'Вариабельность пульса (HRV)',
    missing: 'Нужны ночные замеры Apple Watch за 3 месяца до выбранного периода',
    evaluate: (c) => {
      const a = periodAvg(c, 'hrv', 5);
      const base = c.data.series('hrv', addDays(c.range.from, -90), addDays(c.range.from, -1)).map((p) => p.value);
      if (!a || base.length < 20) return null;
      const m = mean(base)!;
      const spread = Math.max(sd(base) ?? 0, 2);
      const [lo, hi] = [m - spread / 2, m + spread / 2];
      return {
        value: a.value,
        display: fmt(a.value),
        unit: 'мс',
        basis: `среднее по ${days(a.n)}`,
        zones: [zone(lo, 'Ниже вашей нормы', 'mild'), zone(hi, 'Ваша норма', 'normal'), zone(Infinity, 'Выше обычного', 'good')],
        scale: [Math.max(0, m - 2.5 * spread), m + 2.5 * spread],
        reference: `Ваш обычный уровень — ${fmt(lo)}–${fmt(hi)} мс (3 месяца до периода). Общих норм для Apple Watch нет: HRV очень индивидуальна и снижается с возрастом, поэтому сравниваем с вами же`,
        source: 'ваша история',
        tips: (z) =>
          deviates(z)
            ? [
                'Сон 7–9 часов в одно и то же время — главный рычаг HRV',
                'Снизьте на несколько дней объём интенсивных тренировок: накопленная усталость снижает HRV',
                'Алкоголь и плотный ужин незадолго до сна заметно снижают ночную HRV',
                'В долгую HRV растёт от регулярных аэробных тренировок в зоне 2',
              ]
            : [],
        link: '/heart',
      };
    },
  },
  {
    key: 'vo2max',
    group: 'heart',
    label: 'Кардиоформа (VO₂ max)',
    missing: 'Apple Watch оценивает VO₂ max по прогулкам, бегу и походам на улице с GPS от 20 минут',
    evaluate: (c) => {
      const v = c.data.latest('vo2max', c.range.to, 120);
      if (!v) return null;
      const lvl = vo2maxLevel(v.value, c.age, c.sex);
      const pct = Math.round(normalCdf((v.value - lvl.p50) / ((lvl.p75 - lvl.p25) / 1.349)) * 100);
      return {
        value: v.value,
        display: fmt(v.value, 1),
        unit: 'мл/кг/мин',
        basis: `последняя оценка — ${fmtDate(v.date)}`,
        zones: [zone(lvl.p25, 'Низкая', 'bad'), zone(lvl.p50, 'Ниже среднего', 'mild'), zone(lvl.p75, 'Выше среднего', 'good'), zone(Infinity, 'Высокая', 'good')],
        scale: [Math.max(10, lvl.p25 - 10), lvl.p75 + 10],
        tickDecimals: 0,
        reference: `Для ${c.sex === 'female' ? 'женщин' : 'мужчин'} ${lvl.ages} лет медиана — ${fmt(lvl.p50, 1)}, 75-й перцентиль — ${fmt(lvl.p75, 1)}. Вы — примерно на ${Math.min(99, Math.max(1, pct))}-м перцентиле`,
        source: 'FRIEND (Kaminsky et al., 2015, 2022)',
        note: c.sex ? undefined : 'Пол не указан в настройках — сравнение по мужской таблице',
        tips: (z) =>
          deviates(z)
            ? [
                `До медианы не хватает ${fmt(lvl.p50 - v.value, 1)} мл/кг/мин. При регулярных тренировках VO₂ max растёт на 5–15 % за 2–3 месяца`,
                '2–3 тренировки в зоне 2 по 40–60 минут в неделю — в темпе, при котором можно говорить, но не петь',
                'Раз в неделю — интервалы 4×4 минуты на 85–95 % от максимального пульса с 3 минутами лёгкого восстановления',
                'Чтобы часы обновляли оценку, нужны прогулки, бег или походы на улице с GPS от 20 минут',
              ]
            : [],
        link: '/heart',
      };
    },
  },
  {
    key: 'hr_recovery',
    group: 'heart',
    label: 'Восстановление пульса за минуту',
    evaluate: (c) => {
      const a = periodAvg(c, 'hr_recovery', 1);
      const last = a ? null : c.data.latest('hr_recovery', c.range.to, 90);
      const value = a?.value ?? last?.value;
      if (value === undefined) return null;
      return {
        value,
        display: fmt(value),
        unit: 'уд/мин',
        basis: a ? `среднее по ${a.n} ${plural(a.n, 'тренировке', 'тренировкам', 'тренировкам')}` : `после тренировки ${fmtDate(last!.date)}`,
        zones: [zone(12, 'Снижено', 'bad'), zone(Infinity, 'Норма', 'normal')],
        scale: [0, 60],
        reference: 'За первую минуту после нагрузки пульс должен снизиться больше чем на 12 уд/мин',
        source: 'Cole et al., NEJM 1999',
        note: 'Часы считают его после тренировок с высоким пульсом; отдельные значения шумные',
        tips: (z) =>
          deviates(z)
            ? ['Восстановление пульса улучшается вместе с аэробной формой — добавьте тренировки в зоне 2', 'Если значения ниже 12 повторяются после нескольких тренировок — обсудите с врачом']
            : [],
        link: '/heart',
      };
    },
  },
  {
    key: 'bp_systolic',
    group: 'heart',
    label: 'Давление (верхнее)',
    missingLabel: 'Давление',
    missing: 'Тонометр с синхронизацией в «Здоровье» (Omron, Withings и др.) или ручной ввод в приложении «Здоровье»',
    evaluate: (c) => {
      const a = periodAvg(c, 'bp_systolic', 1);
      if (!a) return null;
      return {
        value: a.value,
        display: fmt(a.value),
        unit: 'мм рт. ст.',
        basis: `среднее по ${days(a.n)}`,
        zones: [zone(120, 'Оптимальное', 'good'), zone(130, 'Нормальное', 'normal'), zone(140, 'Высокое нормальное', 'mild'), zone(160, 'Гипертония 1 ст.', 'bad'), zone(Infinity, 'Гипертония 2–3 ст.', 'severe')],
        scale: [90, 180],
        reference: 'Оптимальное — ниже 120/80, нормальное — до 129/84, высокое нормальное — 130–139/85–89, гипертония — от 140/90 (при измерении дома — от 135/85)',
        source: 'ESH 2023; клинические рекомендации Минздрава РФ',
        tips: (z) => (deviates(z) ? BP_TIPS : []),
        link: '/heart',
      };
    },
  },
  {
    key: 'bp_diastolic',
    group: 'heart',
    label: 'Давление (нижнее)',
    evaluate: (c) => {
      const a = periodAvg(c, 'bp_diastolic', 1);
      if (!a) return null;
      return {
        value: a.value,
        display: fmt(a.value),
        unit: 'мм рт. ст.',
        basis: `среднее по ${days(a.n)}`,
        zones: [zone(80, 'Оптимальное', 'good'), zone(85, 'Нормальное', 'normal'), zone(90, 'Высокое нормальное', 'mild'), zone(100, 'Гипертония 1 ст.', 'bad'), zone(Infinity, 'Гипертония 2–3 ст.', 'severe')],
        scale: [50, 115],
        reference: 'Оптимальное — ниже 80, нормальное — до 84, высокое нормальное — 85–89, гипертония — от 90 (дома — от 85)',
        source: 'ESH 2023; клинические рекомендации Минздрава РФ',
        tips: (z) => (deviates(z) ? BP_TIPS : []),
        link: '/heart',
      };
    },
  },

  // ---------- Sleep ----------
  {
    key: 'sleep_duration',
    group: 'sleep',
    label: 'Длительность сна',
    missing: 'Включите отслеживание сна на Apple Watch (приложение «Сон»)',
    evaluate: (c) => {
      const s = c.sleep;
      if (s.nights.length < 3 || s.avgAsleepMin === null) return null;
      const [lo, hi, who] = c.age !== null && c.age >= 65 ? [7, 8, 'людей старше 65 лет'] : c.age !== null && c.age < 18 ? [8, 10, 'подростков'] : [7, 9, 'взрослых 18–64 лет'];
      const avg = s.avgAsleepMin;
      return {
        value: avg / 60,
        display: fmtDuration(avg),
        unit: '',
        basis: `среднее по ${nights(s.nights.length)}`,
        zones: [zone(lo - 1, 'Сильный недосып', 'bad'), zone(lo, 'Ниже нормы', 'mild'), zone(hi, 'Норма', 'normal'), zone(hi + 1, 'Больше нормы', 'neutral'), zone(Infinity, 'Очень много', 'mild')],
        scale: [4, 11],
        reference: `Для ${who} — ${lo}–${hi} часов сна; AASM рекомендует взрослым не меньше 7 часов`,
        source: 'National Sleep Foundation 2015; AASM/SRS 2015',
        tips: (z) =>
          z.below <= lo
            ? [
                `До ${lo} часов не хватает около ${fmtDuration(lo * 60 - avg)} за ночь — сдвигайте отбой на 15–20 минут раньше каждые 3–4 дня`,
                'Вставайте в одно и то же время, включая выходные',
                'Кофеин — не позже чем за 8 часов до сна, алкоголь — не позже чем за 3–4 часа',
                'Прохладная (18–20 °C) тёмная спальня и час без экранов перед сном',
              ]
            : deviates(z)
              ? ['Если вы много спите и всё равно чувствуете усталость — обсудите с врачом: так проявляются апноэ, проблемы со щитовидной железой, депрессия']
              : [],
        link: '/sleep',
      };
    },
  },
  {
    key: 'sleep_deep',
    group: 'sleep',
    label: 'Глубокий сон',
    evaluate: (c) => {
      const staged = c.sleep.nights.filter((n) => n.deep_min !== null && n.rem_min !== null).length;
      if (staged < 3 || !c.sleep.stagePct) return null;
      const v = c.sleep.stagePct.deep;
      const [lo, hi] = STAGE_NORMS.deep;
      return {
        value: v,
        display: fmt(v),
        unit: '% ночи',
        basis: `по ${nights(staged)}`,
        zones: [zone(lo, 'Мало', 'mild'), zone(hi, 'Норма', 'normal'), zone(Infinity, 'Больше типичного', 'good')],
        scale: [0, 30],
        reference: `Обычно ${lo}–${hi} % ночи; с возрастом глубокого сна становится меньше`,
        source: 'нормы полисомнографии; часы оценивают стадии приблизительно',
        tips: (z) =>
          deviates(z)
            ? [
                'Регулярные тренировки — но не позже чем за 2–3 часа до сна',
                'Прохладная спальня (18–20 °C)',
                'Без алкоголя и плотной еды за 3 часа до сна',
                'Дневной сон — не дольше 20–30 минут',
              ]
            : [],
        link: '/sleep',
      };
    },
  },
  {
    key: 'sleep_rem',
    group: 'sleep',
    label: 'REM-сон',
    evaluate: (c) => {
      const staged = c.sleep.nights.filter((n) => n.deep_min !== null && n.rem_min !== null).length;
      if (staged < 3 || !c.sleep.stagePct) return null;
      const v = c.sleep.stagePct.rem;
      const [lo, hi] = STAGE_NORMS.rem;
      return {
        value: v,
        display: fmt(v),
        unit: '% ночи',
        basis: `по ${nights(staged)}`,
        zones: [zone(lo, 'Мало', 'mild'), zone(hi, 'Норма', 'normal'), zone(Infinity, 'Больше типичного', 'neutral')],
        scale: [5, 35],
        reference: `Обычно ${lo}–${hi} % ночи`,
        source: 'нормы полисомнографии; часы оценивают стадии приблизительно',
        tips: (z) =>
          deviates(z)
            ? [
                'Больше всего REM-сна под утро — короткий сон и ранний будильник срезают его первым',
                'Алкоголь подавляет REM-сон даже в небольших дозах',
                'Постоянное время подъёма',
              ]
            : [],
        link: '/sleep',
      };
    },
  },
  {
    key: 'sleep_efficiency',
    group: 'sleep',
    label: 'Эффективность сна',
    evaluate: (c) => {
      const v = c.sleep.efficiency;
      if (v === null || c.sleep.nights.length < 3) return null;
      return {
        value: v,
        display: fmt(v),
        unit: '%',
        basis: `по ${nights(c.sleep.nights.length)}`,
        zones: [zone(85, 'Ниже нормы', 'mild'), zone(Infinity, 'Норма', 'normal')],
        scale: [60, 100],
        reference: 'Сон занимает не меньше 85 % времени в постели',
        source: 'AASM',
        tips: (z) =>
          deviates(z)
            ? [
                'Ложитесь, только когда действительно хочется спать',
                'Не получается уснуть 20 минут — встаньте и займитесь спокойным делом при тусклом свете',
                'Кровать — только для сна: без телефона и сериалов',
              ]
            : [],
        link: '/sleep',
      };
    },
  },
  {
    key: 'sleep_regularity',
    group: 'sleep',
    label: 'Регулярность отбоя',
    evaluate: (c) => {
      const v = c.sleep.bedtimeSdMin;
      if (v === null || c.sleep.nights.length < 7) return null;
      const bedtime = fmtClock(c.sleep.avgBedtime);
      return {
        value: v,
        display: `±${fmt(v)}`,
        unit: 'мин',
        basis: `разброс за ${c.sleep.nights.length} ${plural(c.sleep.nights.length, 'ночь', 'ночи', 'ночей')}`,
        zones: [zone(30, 'Стабильный режим', 'good'), zone(60, 'Норма', 'normal'), zone(Infinity, 'Плавающий режим', 'mild')],
        scale: [0, 120],
        reference: `Время отбоя гуляет не больше чем на ±30–60 минут (обычно вы засыпаете около ${bedtime}). Регулярность сна связана со здоровьем независимо от его длительности`,
        source: 'Windred et al., Sleep 2024',
        tips: (z) =>
          deviates(z)
            ? [
                `Выберите время отбоя около ${bedtime} и держите его ±30 минут, включая выходные`,
                'Будильник на одно и то же время каждый день — самый простой якорь режима',
                'Вечером приглушайте свет, утром выходите на дневной свет',
              ]
            : [],
        link: '/sleep',
      };
    },
  },
  {
    key: 'respiratory_rate',
    group: 'sleep',
    label: 'Частота дыхания во сне',
    evaluate: (c) => {
      const a = periodAvg(c, 'respiratory_rate');
      if (!a) return null;
      return {
        value: a.value,
        display: fmt(a.value, 1),
        unit: 'вдохов/мин',
        basis: `среднее по ${nights(a.n)}`,
        zones: [zone(12, 'Ниже типичной', 'neutral'), zone(20, 'Норма', 'normal'), zone(Infinity, 'Повышена', 'mild')],
        scale: [8, 26],
        reference: 'У взрослых в покое и во сне — 12–20 вдохов в минуту',
        source: 'клинические нормы для взрослых',
        tips: (z) =>
          deviates(z)
            ? [
                'Рост на 2–3 вдоха в минуту выше вашего обычного уровня бывает в начале простуды или после тяжёлой тренировки',
                'Если держится несколько дней или есть одышка — обратитесь к врачу',
              ]
            : [],
        link: '/sleep',
      };
    },
  },
  {
    key: 'spo2',
    group: 'sleep',
    label: 'Кислород в крови',
    evaluate: (c) => {
      const a = periodAvg(c, 'spo2');
      if (!a) return null;
      return {
        value: a.value,
        display: fmt(a.value, 1),
        unit: '%',
        basis: `среднее по ${days(a.n)}`,
        zones: [zone(92, 'Низкий', 'bad'), zone(95, 'Ниже нормы', 'mild'), zone(Infinity, 'Норма', 'normal')],
        scale: [88, 100],
        reference: 'Норма — 95–100 %; ночью у здоровых людей бывают кратковременные снижения',
        source: 'ВОЗ',
        tips: (z) =>
          deviates(z)
            ? [
                'Часто виновато прилегание: носите часы плотно, на 1–2 пальца выше запястной кости',
                'Храп, остановки дыхания во сне и дневная сонливость — повод проверить апноэ сна',
                'Стабильно ниже 92–94 % — обсудите с врачом',
              ]
            : [],
        link: '/heart',
      };
    },
  },

  // ---------- Activity ----------
  {
    key: 'steps',
    group: 'activity',
    label: 'Шаги',
    missing: 'iPhone и Apple Watch считают шаги автоматически',
    evaluate: (c) => {
      const a = periodAvg(c, 'steps');
      if (!a) return null;
      const older = c.age !== null && c.age >= 60;
      const [low, target] = older ? [6000, 8000] : [8000, 10000];
      const gap = Math.max(0, low - a.value);
      return {
        value: a.value,
        display: fmt(a.value),
        unit: 'в день',
        basis: `среднее по ${days(a.n)}`,
        zones: [zone(5000, 'Сидячий образ жизни', 'bad'), zone(low, 'Ниже нормы', 'mild'), zone(target, 'Норма', 'normal'), zone(Infinity, 'Отлично', 'good')],
        scale: [0, target + 5000],
        tickDecimals: 0,
        reference: older
          ? 'После 60 лет польза для здоровья растёт примерно до 6–8 тысяч шагов в день'
          : 'Для взрослых до 60 лет польза для здоровья растёт примерно до 8–10 тысяч шагов в день; меньше 5 тысяч — сидячий образ жизни',
        source: 'Paluch et al., Lancet Public Health 2022; Tudor-Locke et al., 2013',
        tips: (z) =>
          deviates(z)
            ? [
                `До ${fmt(low)} шагов не хватает около ${fmt(Math.round(gap / 100) * 100)} — это примерно ${fmt(Math.max(5, Math.round(gap / 100 / 5) * 5))} минут ходьбы`,
                'Прогулка 10–15 минут после еды заодно сглаживает скачки сахара',
                'Звонки — на ходу, лестница вместо лифта, одна остановка пешком',
              ]
            : [],
        link: '/activity',
      };
    },
  },
  {
    key: 'exercise_week',
    group: 'activity',
    label: 'Активные минуты',
    missing: 'Минуты упражнений считает Apple Watch',
    evaluate: (c) => {
      const a = periodAvg(c, 'exercise_min', 5);
      if (!a) return null;
      const week = a.value * 7;
      return {
        value: week,
        display: fmt(week),
        unit: 'мин в неделю',
        basis: `в среднем за неделю, по ${days(a.n)}`,
        zones: [zone(75, 'Мало', 'bad'), zone(150, 'Ниже нормы', 'mild'), zone(300, 'Норма', 'normal'), zone(Infinity, 'Больше нормы', 'good')],
        scale: [0, 500],
        reference: 'ВОЗ: 150–300 минут умеренной или 75–150 минут интенсивной активности в неделю; больше 300 — дополнительная польза',
        source: 'ВОЗ, 2020',
        tips: (z) =>
          deviates(z)
            ? [
                `Не хватает около ${fmt(150 - week)} минут в неделю — например, ${fmt(Math.ceil((150 - week) / 30))} ${plural(Math.ceil((150 - week) / 30), 'быстрая прогулка', 'быстрые прогулки', 'быстрых прогулок')} по 30 минут`,
                'Засчитывается всё, от чего учащаются дыхание и пульс: быстрая ходьба, велосипед, плавание, игры',
              ]
            : [],
        link: '/activity',
      };
    },
  },
  {
    key: 'strength_week',
    group: 'activity',
    label: 'Силовые тренировки',
    missing: 'Тренировки из Strong или силовые тренировки на Apple Watch',
    evaluate: (c) => {
      const v = c.strengthPerWeek;
      if (v === null || c.range.days < 7) return null;
      return {
        value: v,
        display: fmt(v, 1),
        unit: 'в неделю',
        basis: `за ${fmt(c.range.days / 7, 0)} ${plural(Math.round(c.range.days / 7), 'неделю', 'недели', 'недель')}`,
        zones: [zone(1, 'Почти нет', 'bad'), zone(2, 'Ниже нормы', 'mild'), zone(Infinity, 'Норма', 'normal')],
        scale: [0, 5],
        reference: 'ВОЗ: упражнения на все основные группы мышц — не меньше 2 дней в неделю',
        source: 'ВОЗ, 2020',
        tips: (z) =>
          deviates(z)
            ? [
                '2 тренировки в неделю по 40–60 минут с базовыми движениями: присед, тяга, жим, подтягивания',
                'Для роста мышц — 10–20 рабочих подходов на группу мышц в неделю',
              ]
            : [],
        link: '/training',
      };
    },
  },
  {
    key: 'daylight',
    group: 'activity',
    label: 'Дневной свет',
    evaluate: (c) => {
      const a = periodAvg(c, 'daylight_min', 5);
      if (!a) return null;
      return {
        value: a.value,
        display: fmt(a.value),
        unit: 'мин в день',
        basis: `среднее по ${days(a.n)}`,
        zones: [zone(20, 'Мало', 'mild'), zone(Infinity, 'Норма', 'normal')],
        scale: [0, 120],
        reference: 'Ориентир — не меньше 20–30 минут дневного света в день, лучше в первой половине дня',
        source: 'рекомендации по циркадной гигиене',
        tips: (z) =>
          deviates(z)
            ? [
                'Выходите на улицу утром хотя бы на 15–20 минут — даже в пасмурную погоду там в разы светлее, чем в помещении',
                'Совместите с дорогой на работу пешком или прогулкой после завтрака',
              ]
            : [],
        link: '/activity',
      };
    },
  },

  // ---------- Body ----------
  {
    key: 'bmi',
    group: 'body',
    label: 'Индекс массы тела',
    missing: 'Взвешивайтесь на умных весах — вес попадёт в «Здоровье»; рост укажите в настройках',
    evaluate: (c) => {
      const w = recentReading(c.data, c.range.to, 'weight');
      const h = c.height;
      const fromMetric = !w || !h ? recentReading(c.data, c.range.to, 'bmi') : null;
      const value = w && h ? w.value / (h / 100) ** 2 : fromMetric?.value;
      if (value === undefined) return null;
      const range = h ? ` При росте ${fmt(h)} см это ${fmt(18.5 * (h / 100) ** 2)}–${fmt(24.9 * (h / 100) ** 2)} кг` : '';
      return {
        value,
        display: fmt(value, 1),
        unit: 'кг/м²',
        basis: (w && h ? w : fromMetric)!.basis,
        zones: [zone(18.5, 'Недостаток массы', 'mild'), zone(25, 'Норма', 'normal'), zone(30, 'Избыточная масса', 'mild'), zone(Infinity, 'Ожирение', 'bad')],
        scale: [15, 35],
        tickDecimals: 1,
        reference: `ВОЗ: норма — 18,5–24,9.${range}`,
        source: 'ВОЗ',
        note: 'ИМТ не отличает мышцы от жира — при большой мышечной массе ориентируйтесь на процент жира',
        tips: (z) =>
          !deviates(z)
            ? []
            : z.below === 18.5
              ? ['Профицит 250–500 ккал в день вместе с силовыми тренировками', 'Белок 1,6–2,2 г на кг веса']
              : [
                  'Дефицит 300–500 ккал в день даёт 0,3–0,5 кг в неделю без потери мышц',
                  'Белок 1,6–2,2 г/кг и силовые тренировки сохраняют мышцы при снижении веса',
                  'Взвешивайтесь утром натощак и смотрите на тренд, а не на отдельные цифры',
                ],
        link: '/body',
      };
    },
  },
  {
    key: 'body_fat',
    group: 'body',
    label: 'Процент жира',
    missing: 'Умные весы с анализом состава тела (OKOK и др.); для оценки нужны пол и дата рождения в настройках',
    evaluate: (c) => {
      const r = recentReading(c.data, c.range.to, 'body_fat');
      if (!r || !c.sex) return null;
      const age = c.age ?? 30;
      const table: Record<'male' | 'female', [number, number, number][]> = {
        male: [
          [8, 20, 25],
          [11, 22, 28],
          [13, 25, 30],
        ],
        female: [
          [21, 33, 39],
          [23, 34, 40],
          [24, 36, 42],
        ],
      };
      const band = age < 40 ? 0 : age < 60 ? 1 : 2;
      const [lo, hi, over] = table[c.sex][band];
      const ages = ['20–39', '40–59', '60–79'][band];
      const v = r.value;
      // Fat to lose to reach the top of the range while keeping lean mass
      const fatToLose = c.weight ? c.weight - (c.weight * (1 - v / 100)) / (1 - hi / 100) : null;
      return {
        value: v,
        display: fmt(v, 1),
        unit: '%',
        basis: r.basis,
        zones: [zone(lo, 'Ниже нормы', 'mild'), zone(hi, 'Норма', 'normal'), zone(over, 'Выше нормы', 'mild'), zone(Infinity, 'Высокий', 'bad')],
        scale: [Math.max(0, lo - 6), over + 8],
        reference: `Для ${people(c)} ${ages} лет здоровый диапазон — ${lo}–${hi} %`,
        source: 'Gallagher et al., AJCN 2000',
        note: 'Весы с биоимпедансом ошибаются на 3–5 п. п. — сравнивайте замеры в одинаковых условиях: утром, натощак',
        tips: (z) =>
          !deviates(z)
            ? []
            : v < lo
              ? ['Не урезайте калории дальше: слишком низкий процент жира нарушает гормональный фон', 'Если цель — рельеф, держите калории на уровне поддержания и набирайте мышцы']
              : [
                  ...(fatToLose && fatToLose > 0
                    ? [`До верхней границы нормы (${hi} %) — ${fatToLose < 0.5 ? 'меньше полукилограмма' : `около ${fmt(fatToLose, 1)} кг`} жира при сохранении мышц`]
                    : []),
                  'Умеренный дефицит 300–500 ккал в день и белок 1,6–2,2 г на кг веса',
                  'Силовые 2–4 раза в неделю — чтобы уходил жир, а не мышцы',
                  'Сон 7–9 часов: при недосыпе на той же диете уходит больше мышц и меньше жира',
                ],
        link: '/body',
      };
    },
  },
  {
    key: 'waist',
    group: 'body',
    label: 'Талия к росту',
    evaluate: (c) => {
      const r = recentReading(c.data, c.range.to, 'waist', 180);
      if (!r) return null;
      const h = c.height;
      const tips = (z: Zone) =>
        deviates(z) ? ['Талия — маркер висцерального жира и уменьшается вместе с общим процентом жира', 'Силовые тренировки, умеренный дефицит калорий и сон 7–9 часов'] : [];
      if (!h) {
        const [ok, high] = c.sex === 'female' ? [80, 88] : [94, 102];
        return {
          value: r.value,
          display: fmt(r.value),
          unit: 'см',
          basis: r.basis,
          zones: [zone(ok, 'Норма', 'normal'), zone(high, 'Повышенный риск', 'mild'), zone(Infinity, 'Высокий риск', 'bad')],
          scale: [ok - 25, high + 15],
          reference: `Окружность талии у ${people(c)} — меньше ${ok} см`,
          source: 'IDF',
          tips,
          link: '/body',
        };
      }
      const ratio = r.value / h;
      return {
        value: ratio,
        display: fmt(ratio, 2),
        unit: '',
        basis: r.basis,
        zones: [zone(0.4, 'Ниже типичного', 'neutral'), zone(0.5, 'Норма', 'normal'), zone(0.6, 'Повышенный риск', 'mild'), zone(Infinity, 'Высокий риск', 'bad')],
        scale: [0.35, 0.7],
        tickDecimals: 1,
        reference: `Талия меньше половины роста: при ${fmt(h)} см — до ${fmt(h / 2)} см (сейчас ${fmt(r.value)} см)`,
        source: 'NICE 2022',
        tips,
        link: '/body',
      };
    },
  },

  // ---------- Nutrition ----------
  {
    key: 'protein_per_kg',
    group: 'nutrition',
    label: 'Белок',
    missing: 'Ведите дневник питания в FatSecret — приёмы пищи придут через «Здоровье»',
    evaluate: (c) => {
      const v = c.food.proteinPerKg;
      if (v === null || c.food.loggedDays < 3) return null;
      const trains = (c.strengthPerWeek ?? 0) >= 1 || c.workoutsPerWeek >= 2;
      const w = c.weight;
      const target = w ? w * 1.6 : null;
      return {
        value: v,
        display: fmt(v, 1),
        unit: 'г на кг веса',
        basis: `по ${days(c.food.loggedDays)} с записями`,
        zones: trains
          ? [zone(0.8, 'Мало', 'bad'), zone(1.6, 'Ниже нормы для тренировок', 'mild'), zone(2.2, 'Норма', 'normal'), zone(Infinity, 'Больше нормы', 'neutral')]
          : [zone(0.8, 'Мало', 'mild'), zone(Infinity, 'Норма', 'normal')],
        scale: [0, 3],
        tickDecimals: 1,
        reference: trains
          ? `При регулярных тренировках — 1,6–2,2 г на кг веса в день${w ? ` (${fmt(w * 1.6)}–${fmt(w * 2.2)} г)` : ''}; минимум для всех — 0,8 г/кг`
          : 'Минимум — 0,8 г на кг веса в день; при силовых тренировках — 1,6–2,2 г/кг',
        source: 'ISSN 2017; Morton et al., BJSM 2018',
        note: c.foodIncomplete ? FOOD_NOTE : undefined,
        tips: (z) =>
          z.tone === 'neutral'
            ? ['Больше 2,2 г/кг не даёт мышцам дополнительной пользы — часть белка можно заменить овощами и цельными злаками']
            : deviates(z)
              ? [
                  ...(target && c.food.protein !== null
                    ? [`Сейчас около ${fmt(c.food.protein)} г в день — добавьте ${fmt(Math.max(5, Math.round((target - c.food.protein) / 5) * 5))} г, чтобы выйти на ${fmt(target)} г`]
                    : []),
                  'Распределите белок на 3–4 приёма по 30–40 г',
                  'Простые источники: 200 г творога 5 % — 34 г, 150 г куриной грудки — 35 г, 3 яйца — 19 г, 200 г греческого йогурта — 20 г, порция протеина — около 25 г',
                ]
              : [],
        link: '/nutrition',
      };
    },
  },
  {
    key: 'fiber',
    group: 'nutrition',
    label: 'Клетчатка',
    evaluate: (c) => {
      const v = c.food.fiber;
      if (v === null || c.food.loggedDays < 3) return null;
      const optimal = c.sex === 'female' ? ((c.age ?? 30) > 50 ? 21 : 25) : (c.age ?? 30) > 50 ? 30 : 38;
      return {
        value: v,
        display: fmt(v),
        unit: 'г в день',
        basis: `по ${days(c.food.loggedDays)} с записями`,
        zones: [zone(15, 'Очень мало', 'bad'), zone(25, 'Мало', 'mild'), zone(Infinity, 'Норма', 'normal')],
        scale: [0, 45],
        reference: `ВОЗ — не меньше 25 г в день; для ${people(c)} вашего возраста оптимально около ${optimal} г (14 г на 1000 ккал)`,
        source: 'ВОЗ 2023; Институт медицины США',
        note: c.foodIncomplete ? FOOD_NOTE : undefined,
        tips: (z) =>
          deviates(z)
            ? [
                `До 25 г не хватает около ${fmt(25 - v)} г в день`,
                '400+ г овощей и фруктов в день дают 10–12 г',
                '150 г варёной чечевицы или фасоли — ещё 10–12 г',
                'Цельнозерновые вместо белых: 50 г овсянки — 5 г, 2 ломтика цельнозернового хлеба — 4 г',
                'Наращивайте постепенно и пейте больше воды',
              ]
            : [],
        link: '/nutrition',
      };
    },
  },
  {
    key: 'sugar',
    group: 'nutrition',
    label: 'Сахар',
    evaluate: (c) => {
      const v = c.food.sugar;
      if (v === null || c.food.loggedDays < 3) return null;
      return {
        value: v,
        display: fmt(v),
        unit: 'г в день',
        basis: `по ${days(c.food.loggedDays)} с записями`,
        zones: [zone(50, 'Норма', 'normal'), zone(100, 'Выше нормы', 'mild'), zone(Infinity, 'Много', 'bad')],
        scale: [0, 120],
        reference: 'ВОЗ: свободного сахара — меньше 10 % калорий (около 50 г), лучше меньше 25 г. Дневник считает весь сахар, включая фрукты и молочные продукты',
        source: 'ВОЗ 2015',
        note: c.foodIncomplete ? FOOD_NOTE : undefined,
        tips: (z) =>
          deviates(z)
            ? [
                'Главные источники лишнего сахара — сладкие напитки и соки, сладости, выпечка, сладкие йогурты',
                'Замените сладкие напитки водой или напитками без сахара',
                'Сладкое — после основного приёма пищи, а не отдельным перекусом',
              ]
            : [],
        link: '/nutrition',
      };
    },
  },
  {
    key: 'saturated_fat',
    group: 'nutrition',
    label: 'Насыщенные жиры',
    evaluate: (c) => {
      const g = foodAvg(c, 'saturated_fat');
      if (g === null || !c.food.kcal) return null;
      const v = ((g * 9) / c.food.kcal) * 100;
      return {
        value: v,
        display: fmt(v),
        unit: '% калорий',
        basis: `по ${days(c.food.loggedDays)} с записями, ${fmt(g)} г в день`,
        zones: [zone(10, 'Норма', 'normal'), zone(Infinity, 'Выше нормы', 'mild')],
        scale: [0, 20],
        reference: 'ВОЗ: насыщенные жиры — меньше 10 % калорий',
        source: 'ВОЗ 2023',
        note: c.foodIncomplete ? FOOD_NOTE : undefined,
        tips: (z) => (deviates(z) ? ['Меньше колбас, жирного мяса, сливочного масла и выпечки', 'Больше рыбы, орехов и растительных масел'] : []),
        link: '/nutrition',
      };
    },
  },
  {
    key: 'sodium',
    group: 'nutrition',
    label: 'Натрий (соль)',
    evaluate: (c) => {
      const v = c.food.sodium;
      if (v === null || c.food.loggedDays < 3) return null;
      const unreliable = v < 600;
      return {
        value: v,
        display: fmt(v),
        unit: 'мг в день',
        basis: `по ${days(c.food.loggedDays)} с записями`,
        zones: [zone(2000, 'Норма', 'normal'), zone(3000, 'Выше нормы', 'mild'), zone(Infinity, 'Много', 'bad')],
        scale: [0, 4000],
        reference: 'ВОЗ: меньше 2000 мг натрия в день — это 5 г соли',
        source: 'ВОЗ 2023',
        note: unreliable ? 'Похоже, натрий указан не у всех продуктов в дневнике — реальное потребление, скорее всего, выше' : undefined,
        unreliable,
        tips: (z) =>
          deviates(z) ? ['Больше всего соли — в готовых продуктах: колбасе, сыре, хлебе, соусах, фастфуде', 'Не досаливайте, используйте специи, травы и лимон'] : [],
        link: '/nutrition',
      };
    },
  },
  {
    key: 'water',
    group: 'nutrition',
    label: 'Вода',
    evaluate: (c) => {
      const a = periodAvg(c, 'water', 5);
      if (!a) return null;
      const target = c.sex === 'female' ? 1600 : 2000;
      return {
        value: a.value,
        display: fmt(a.value),
        unit: 'мл в день',
        basis: `среднее по ${days(a.n)}`,
        zones: [zone(target * 0.75, 'Мало', 'mild'), zone(Infinity, 'Норма', 'normal')],
        scale: [0, 3500],
        reference: `EFSA: всего воды с едой и напитками — 2,5 л в день для мужчин и 2 л для женщин; из напитков — около ${fmt(target)} мл`,
        source: 'EFSA 2010',
        tips: (z) => (deviates(z) ? ['Держите бутылку воды на виду и пейте стакан с каждым приёмом пищи', 'В жару и в дни тренировок нужно больше'] : []),
        link: '/nutrition',
      };
    },
  },
  {
    key: 'caffeine',
    group: 'nutrition',
    label: 'Кофеин',
    evaluate: (c) => {
      const a = periodAvg(c, 'caffeine', 3);
      if (!a) return null;
      return {
        value: a.value,
        display: fmt(a.value),
        unit: 'мг в день',
        basis: `среднее по ${days(a.n)}`,
        zones: [zone(400, 'Норма', 'normal'), zone(Infinity, 'Много', 'mild')],
        scale: [0, 600],
        reference: 'EFSA: до 400 мг в день (около 4 чашек кофе) и не больше 200 мг за раз',
        source: 'EFSA 2015',
        tips: (z) => (deviates(z) ? ['Последняя чашка — до 14:00: кофеин мешает глубокому сну даже через 6–8 часов', 'Снижайте постепенно, чтобы избежать головной боли'] : []),
        link: '/nutrition',
      };
    },
  },

  // ---------- Hearing ----------
  {
    key: 'headphone_audio',
    group: 'hearing',
    label: 'Громкость в наушниках',
    evaluate: (c) => {
      const a = periodAvg(c, 'headphone_audio');
      if (!a) return null;
      return {
        value: a.value,
        display: fmt(a.value),
        unit: 'дБ',
        basis: `среднее по ${days(a.n)}`,
        zones: [zone(80, 'Безопасно', 'normal'), zone(85, 'Громко', 'mild'), zone(Infinity, 'Опасно громко', 'bad')],
        scale: [50, 100],
        reference: 'ВОЗ: до 80 дБ безопасно до 40 часов в неделю; каждые +3 дБ вдвое сокращают безопасное время',
        source: 'ВОЗ / МСЭ H.870, 2019',
        tips: (z) =>
          deviates(z)
            ? [
                'Включайте шумоподавление вместо того, чтобы прибавлять громкость',
                'Правило 60/60: не больше 60 % громкости и не дольше 60 минут подряд',
                'iPhone умеет приглушать громкие звуки: Настройки → Звуки, тактильные сигналы → Безопасность наушников',
              ]
            : [],
      };
    },
  },
  {
    key: 'env_audio',
    group: 'hearing',
    label: 'Шум вокруг',
    evaluate: (c) => {
      const a = periodAvg(c, 'env_audio');
      if (!a) return null;
      return {
        value: a.value,
        display: fmt(a.value),
        unit: 'дБ',
        basis: `среднее по ${days(a.n)}`,
        zones: [zone(70, 'Норма', 'normal'), zone(80, 'Шумно', 'mild'), zone(Infinity, 'Опасный шум', 'bad')],
        scale: [40, 95],
        reference: 'Средний шум до 70 дБ не вредит слуху; от 80 дБ при долгом воздействии появляется риск',
        source: 'ВОЗ',
        tips: (z) => (deviates(z) ? ['Беруши или наушники с шумоподавлением в метро, на концертах и в шумных помещениях'] : []),
      };
    },
  },

  // ---------- Mobility ----------
  {
    key: 'walking_speed',
    group: 'mobility',
    label: 'Скорость ходьбы',
    missing: 'iPhone измеряет походку сам, когда лежит в кармане',
    evaluate: (c) => {
      const a = periodAvg(c, 'walking_speed');
      if (!a) return null;
      return {
        value: a.value,
        display: fmt(a.value, 1),
        unit: 'км/ч',
        basis: `среднее по ${days(a.n)}`,
        zones: [zone(3.6, 'Медленная', 'bad'), zone(4, 'Ниже типичной', 'mild'), zone(Infinity, 'Норма', 'normal')],
        scale: [2.5, 6.5],
        tickDecimals: 1,
        reference: 'Обычная скорость ходьбы здорового взрослого — около 4,7 км/ч (1,3 м/с); медленнее 3,6 км/ч — маркер риска в старшем возрасте',
        source: 'Apple, Mobility Metrics 2022; Studenski et al., JAMA 2011',
        tips: (z) =>
          deviates(z)
            ? ['Скорость ходьбы растёт вместе с общей формой: быстрые прогулки и силовые на ноги', 'iPhone меряет её, когда телефон в кармане: дома и в толпе значения ниже']
            : [],
        link: '/activity',
      };
    },
  },
  {
    key: 'double_support',
    group: 'mobility',
    label: 'Опора на обе ноги',
    evaluate: (c) => {
      const a = periodAvg(c, 'double_support');
      if (!a) return null;
      return {
        value: a.value,
        display: fmt(a.value, 1),
        unit: '% шага',
        basis: `среднее по ${days(a.n)}`,
        zones: [zone(20, 'Ниже типичного', 'good'), zone(40, 'Норма', 'normal'), zone(Infinity, 'Выше типичного', 'mild')],
        scale: [10, 50],
        reference: 'При обычной ходьбе 20–40 % времени шага приходится на опору на обе ноги; чем меньше, тем лучше равновесие',
        source: 'Apple, Mobility Metrics 2022',
        tips: (z) => (deviates(z) ? ['Упражнения на равновесие: стойка на одной ноге, выпады, ходьба по линии', 'Силовые на ноги и ягодицы'] : []),
        link: '/activity',
      };
    },
  },
  {
    key: 'walking_asymmetry',
    group: 'mobility',
    label: 'Асимметрия походки',
    evaluate: (c) => {
      const a = periodAvg(c, 'walking_asymmetry');
      if (!a) return null;
      return {
        value: a.value,
        display: fmt(a.value, 1),
        unit: '% шагов',
        basis: `среднее по ${days(a.n)}`,
        zones: [zone(10, 'Норма', 'normal'), zone(35, 'Повышена', 'mild'), zone(Infinity, 'Асимметрия', 'bad')],
        scale: [0, 50],
        reference: 'Обычно асимметричны лишь единицы процентов шагов; от 35 % Apple считает походку асимметричной',
        source: 'Apple, Mobility Metrics 2022',
        tips: (z) =>
          deviates(z)
            ? ['Временная асимметрия бывает из-за травмы, неудобной обуви или тяжёлой сумки на одном плече', 'Держится несколько недель или есть боль — покажитесь травматологу или ортопеду']
            : [],
        link: '/activity',
      };
    },
  },
];

const FOOD_NOTE = 'Похоже, в дневник попадает не вся еда: калорий записано заметно меньше, чем тратится. Реальные цифры, скорее всего, выше';

const ORDER = new Map(NORMS.map((n, i) => [n.key, i]));

/**
 * A slight deviation within 3 % of the scale from a normal zone (body fat 20.1 % at a 20 % limit)
 * is within measurement error: it keeps its tips but is not counted as outside the norm.
 */
function borderline(r: Evaluated, z: Zone): boolean {
  if (z.tone !== 'mild') return false;
  const i = r.zones.indexOf(z);
  const margin = (r.scale[1] - r.scale[0]) * 0.03;
  const prev = r.zones[i - 1];
  const next = r.zones[i + 1];
  return (!!prev && !isDeviation(prev.tone) && r.value - prev.below <= margin) || (!!next && !isDeviation(next.tone) && z.below - r.value <= margin);
}

/** Compares the period with the reference ranges. */
export function evaluateNorms(data: HealthData, range: DateRange): NormsReport {
  const c = makeCtx(data, range);
  const results: NormResult[] = [];
  const missing: MissingNorm[] = [];
  for (const def of NORMS) {
    let r: Evaluated | null = null;
    try {
      r = def.evaluate(c);
    } catch (e) {
      console.warn('norm failed', def.key, e);
    }
    if (!r) {
      if (def.missing) missing.push({ key: def.key, group: def.group, label: def.missingLabel ?? def.label, hint: def.missing });
      continue;
    }
    const z = zoneOf(r.zones, r.value);
    results.push({
      ...r,
      key: def.key,
      group: def.group,
      label: def.label,
      zone: borderline(r, z) ? { ...z, label: 'На границе нормы', tone: 'neutral' } : z,
      tickDecimals: r.tickDecimals ?? 0,
      tips: r.tips(z),
    });
  }
  return { results, missing, age: c.age, sex: c.sex };
}
