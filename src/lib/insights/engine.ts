// Rule-based recommendations. Every rule looks at the user's own data (and baselines) and
// returns an insight with a concrete, actionable suggestion. Not medical advice.

import { addDays, dateRange, dayNum, isoWeekday } from '@shared/time.ts';
import type { HealthData } from '../data/dataset.ts';
import { metricMeta } from '../data/dataset.ts';
import { ringClosure, streak } from '../analytics/activity.ts';
import { discoverCorrelations } from '../analytics/correlations.ts';
import { baseline, readiness, vo2maxLevel } from '../analytics/heart.ts';
import { evaluateNorms, isDeviation, type NormGroup } from '../analytics/norms.ts';
import { lastDays } from '../analytics/period.ts';
import { analyzeExperiment, summarize } from '../analytics/experiments.ts';
import { latestAssessment } from '../analytics/signals.ts';
import type { Experiment } from '../data/types.ts';
import { tagImpacts } from '../analytics/journal.ts';
import { LEG_GROUPS, MAJOR_GROUPS, MUSCLE_LABELS, movementOf } from '../analytics/muscles.ts';
import { NUTRIENT_TARGETS, adaptiveTdee, calorieFloor, caloriesForRate, isTdeeSuspicious, summarizeNutrition } from '../analytics/nutrition.ts';
import { summarizeSleep } from '../analytics/sleep.ts';
import { linearRegression, mean } from '../analytics/stats.ts';
import { acwr, exerciseSummaries, muscleWeeklySets, personalRecords } from '../analytics/training.ts';
import { analyzeWeight } from '../analytics/weight.ts';
import { fmt, fmtClock, fmtDate, fmtDuration, fmtSigned, plural } from '../format.ts';

export type Severity = 'good' | 'info' | 'warning' | 'critical';
export type InsightCategory = 'sleep' | 'recovery' | 'activity' | 'body' | 'nutrition' | 'training' | 'patterns' | 'data';

export interface Insight {
  id: string;
  category: InsightCategory;
  severity: Severity;
  title: string;
  text: string;
  action?: string;
  link?: string;
  priority: number;
}

export const CATEGORY_LABELS: Record<InsightCategory, string> = {
  sleep: 'Сон',
  recovery: 'Восстановление',
  activity: 'Активность',
  body: 'Тело',
  nutrition: 'Питание',
  training: 'Тренировки',
  patterns: 'Закономерности',
  data: 'Данные',
};

const BASE_PRIORITY: Record<Severity, number> = { critical: 100, warning: 80, info: 50, good: 40 };

type Rule = (c: Ctx) => Insight | Insight[] | null | undefined;

interface Ctx {
  data: HealthData;
  /** Reference day: today, or the last day with data if the sync is behind. */
  ref: string;
  experiments: Experiment[];
}

function ins(i: Omit<Insight, 'priority'> & { priority?: number }): Insight {
  return { ...i, priority: (i.priority ?? 0) + BASE_PRIORITY[i.severity] };
}

const avg = (c: Ctx, metric: string, days: number, endOffset = 0) =>
  c.data.avg(metric, addDays(c.ref, -(days - 1) - endOffset), addDays(c.ref, -endOffset));

// ---------------------------------------------------------------------------
// Data freshness
// ---------------------------------------------------------------------------

const freshness: Rule = ({ data }) => {
  if (!data.lastDate) return null;
  const lag = dayNum(data.today) - dayNum(data.lastDate);
  if (lag <= 2) return null;
  return ins({
    id: 'data-stale',
    category: 'data',
    severity: 'info',
    title: 'Данные давно не обновлялись',
    text: `Последние данные — за ${fmtDate(data.lastDate, 'long')} (${lag} ${plural(lag, 'день', 'дня', 'дней')} назад). Рекомендации посчитаны на эту дату.`,
    action: 'Откройте приложение HealthTrack на iPhone — оно само выгрузит свежие данные из «Здоровья».',
    link: '/sources',
    priority: 30,
  });
};

// ---------------------------------------------------------------------------
// Sleep
// ---------------------------------------------------------------------------

const sleepDuration: Rule = (c) => {
  const week = summarizeSleep(c.data, addDays(c.ref, -6), c.ref);
  if (week.nights.length < 4 || week.avgAsleepMin === null) return null;
  const goal = c.data.profile.goal_sleep_hours * 60;
  const gap = goal - week.avgAsleepMin;
  if (gap > 30) {
    return ins({
      id: 'sleep-short',
      category: 'sleep',
      severity: gap > 75 ? 'warning' : 'info',
      title: 'Недосып',
      text: `За последние ${week.nights.length} ${plural(week.nights.length, 'ночь', 'ночи', 'ночей')} вы спали в среднем ${fmtDuration(week.avgAsleepMin)} — на ${fmtDuration(gap)} меньше цели.${week.debt14Min ? ` Накопленный дефицит за 2 недели: ${fmtDuration(week.debt14Min)}.` : ''}`,
      action: 'Сдвиньте отбой на 20–30 минут раньше в ближайшие вечера и не пытайтесь «отоспаться» больше чем на час в выходные.',
      link: '/sleep',
      priority: Math.min(15, gap / 6),
    });
  }
  if (gap <= 15) {
    return ins({
      id: 'sleep-ok',
      category: 'sleep',
      severity: 'good',
      title: 'Сон в норме',
      text: `В среднем ${fmtDuration(week.avgAsleepMin)} за ночь за последнюю неделю — цель выполняется.`,
      link: '/sleep',
    });
  }
  return null;
};

const sleepRegularity: Rule = (c) => {
  const s = summarizeSleep(c.data, addDays(c.ref, -13), c.ref);
  const out: Insight[] = [];
  if (s.bedtimeSdMin !== null && s.nights.length >= 7) {
    if (s.bedtimeSdMin > 60) {
      out.push(
        ins({
          id: 'sleep-irregular',
          category: 'sleep',
          severity: 'warning',
          title: 'Плавающий режим сна',
          text: `Время отхода ко сну за 2 недели гуляет в среднем на ±${fmtDuration(s.bedtimeSdMin)} (обычно около ${fmtClock(s.avgBedtime)}). Нерегулярный режим ухудшает качество сна и восстановление даже при достаточной длительности.`,
          action: `Выберите постоянное время отбоя около ${fmtClock(s.avgBedtime)} и держите его ±30 минут, включая выходные.`,
          link: '/sleep',
        }),
      );
    } else if (s.bedtimeSdMin < 30) {
      out.push(
        ins({
          id: 'sleep-regular',
          category: 'sleep',
          severity: 'good',
          title: 'Стабильный режим',
          text: `Вы ложитесь спать в одно и то же время (около ${fmtClock(s.avgBedtime)}, разброс ±${fmtDuration(s.bedtimeSdMin)}).`,
          link: '/sleep',
        }),
      );
    }
  }
  if (s.avgBedtime !== null && s.avgBedtime > 60 && s.avgBedtime < 6 * 60) {
    out.push(
      ins({
        id: 'sleep-late',
        category: 'sleep',
        severity: 'info',
        title: 'Поздний отбой',
        text: `В среднем вы засыпаете в ${fmtClock(s.avgBedtime)}. Поздний сон чаще сопровождается его нехваткой и меньшей долей глубокого сна.`,
        action: 'Попробуйте приглушить свет и убрать экраны за час до сна, сдвигая отбой на 15 минут раньше каждые несколько дней.',
        link: '/sleep',
      }),
    );
  }
  const month = summarizeSleep(c.data, addDays(c.ref, -29), c.ref);
  if (month.socialJetlagMin !== null && month.socialJetlagMin >= 60) {
    out.push(
      ins({
        id: 'sleep-jetlag',
        category: 'sleep',
        severity: 'info',
        title: 'Социальный джетлаг',
        text: `Середина сна в выходные смещена на ${fmtDuration(month.socialJetlagMin)} относительно будней — организм каждую неделю «перелетает» часовой пояс.`,
        action: 'Старайтесь вставать в выходные не более чем на час позже обычного.',
        link: '/sleep',
      }),
    );
  }
  if (s.stagePct && s.stagePct.deep < 10 && s.nights.length >= 7) {
    out.push(
      ins({
        id: 'sleep-deep-low',
        category: 'sleep',
        severity: 'info',
        title: 'Мало глубокого сна',
        text: `Глубокий сон — ${fmt(s.stagePct.deep, 0)} % времени (типично 10–20 %). Носимые устройства оценивают стадии приблизительно, но тренд показателен.`,
        action: 'Глубокому сну помогают регулярные тренировки, прохладная спальня (18–20 °C), отказ от алкоголя и плотной еды за 3 часа до сна.',
        link: '/sleep',
      }),
    );
  }
  if (s.efficiency !== null && s.efficiency < 85 && s.nights.length >= 7) {
    out.push(
      ins({
        id: 'sleep-efficiency',
        category: 'sleep',
        severity: 'info',
        title: 'Низкая эффективность сна',
        text: `Вы спите ${fmt(s.efficiency, 0)} % времени в постели (норма — от 85 %).`,
        action: 'Ложитесь, когда действительно хочется спать, и не оставайтесь в кровати надолго после пробуждения.',
        link: '/sleep',
      }),
    );
  }
  return out;
};

// ---------------------------------------------------------------------------
// Recovery
// ---------------------------------------------------------------------------

const readinessRule: Rule = (c) => {
  if (c.ref !== c.data.today) return null;
  const r = readiness(c.data, c.ref);
  if (!r) return null;
  const weakest = [...r.components].sort((a, b) => a.score - b.score)[0];
  if (r.score < 40) {
    return ins({
      id: 'readiness-low',
      category: 'recovery',
      severity: 'warning',
      title: `Готовность ${r.score}/100 — день для восстановления`,
      text: `Слабее всего: ${weakest.label.toLowerCase()} (${weakest.detail}).`,
      action: 'Сегодня лучше лёгкая активность: прогулка, мобильность, растяжка. Интенсивную тренировку перенесите на завтра.',
      link: '/',
      priority: 10,
    });
  }
  if (r.score >= 75) {
    return ins({
      id: 'readiness-high',
      category: 'recovery',
      severity: 'good',
      title: `Готовность ${r.score}/100`,
      text: 'Показатели восстановления выше вашей нормы — хороший день для интенсивной тренировки или нового рекорда.',
      link: '/',
      priority: 5,
    });
  }
  return null;
};

/** Early signs of illness or poor recovery in this morning's data (the iPhone app also notifies). */
const signalsRule: Rule = (c) => {
  const a = latestAssessment(c.data, c.ref);
  if (!a || a.level === 'none' || !a.kind) return null;
  return ins({
    id: `signals-${a.kind}`,
    category: 'recovery',
    severity: a.level === 'warning' ? 'warning' : 'info',
    title: a.title,
    text: a.body,
    action: a.advice[0],
    link: '/heart#signals',
    priority: a.level === 'warning' ? 20 : 4,
  });
};

const hrvTrend: Rule = (c) => {
  const recent = avg(c, 'hrv', 7);
  const base = baseline(c.data, 'hrv', addDays(c.ref, -6), 60, 20);
  const n = c.data.series('hrv', addDays(c.ref, -6), c.ref).length;
  if (recent === null || !base || n < 4) return null;
  const z = (recent - base.mean) / base.sd;
  const rhr = avg(c, 'resting_hr', 7);
  const rhrBase = baseline(c.data, 'resting_hr', addDays(c.ref, -6), 60, 20);
  const rhrUp = rhr !== null && rhrBase ? rhr - rhrBase.mean : null;
  if (z < -1) {
    return ins({
      id: 'hrv-low',
      category: 'recovery',
      severity: rhrUp !== null && rhrUp >= 3 ? 'warning' : 'info',
      title: 'HRV ниже вашей нормы',
      text: `Средняя вариабельность за неделю — ${fmt(recent)} мс против обычных ${fmt(base.mean)} мс${rhrUp !== null && rhrUp >= 3 ? `, а пульс покоя выше нормы на ${fmt(rhrUp)} уд/мин` : ''}. Так организм часто реагирует на накопленную усталость, стресс, недосып, алкоголь или начинающуюся простуду.`,
      action: 'Снизьте интенсивность тренировок на 2–3 дня, добавьте сна и проверьте, не было ли поздней еды или алкоголя.',
      link: '/heart',
      priority: 8,
    });
  }
  if (z > 0.75) {
    return ins({
      id: 'hrv-high',
      category: 'recovery',
      severity: 'good',
      title: 'HRV выше обычного',
      text: `Средняя вариабельность за неделю — ${fmt(recent)} мс (норма ${fmt(base.mean)} мс): нервная система хорошо восстанавливается.`,
      link: '/heart',
    });
  }
  return null;
};

const rhrTrend: Rule = (c) => {
  const s = c.data.series('resting_hr', addDays(c.ref, -89), c.ref);
  if (s.length < 30) return null;
  const reg = linearRegression(
    s.map((p) => dayNum(p.date)),
    s.map((p) => p.value),
  );
  if (!reg) return null;
  const perMonth = reg.slope * 30;
  if (perMonth <= -0.7) {
    return ins({
      id: 'rhr-down',
      category: 'recovery',
      severity: 'good',
      title: 'Пульс покоя снижается',
      text: `За 3 месяца пульс покоя снижается примерно на ${fmt(Math.abs(perMonth), 1)} уд/мин в месяц — признак растущей аэробной формы.`,
      link: '/heart',
    });
  }
  if (perMonth >= 1) {
    return ins({
      id: 'rhr-up',
      category: 'recovery',
      severity: 'info',
      title: 'Пульс покоя растёт',
      text: `За 3 месяца пульс покоя растёт примерно на ${fmt(perMonth, 1)} уд/мин в месяц.`,
      action: 'Частые причины — снижение кардионагрузки, недосып, стресс, кофеин или алкоголь. Добавьте 2–3 аэробные тренировки в неделю.',
      link: '/heart',
    });
  }
  return null;
};

const vo2Rule: Rule = (c) => {
  const v = c.data.latest('vo2max', c.ref, 60);
  if (!v) return null;
  const lvl = vo2maxLevel(v.value, c.data.age(), c.data.profile.sex);
  const before = c.data.latest('vo2max', addDays(v.date, -60));
  const delta = before ? v.value - before.value : null;
  const deltaText = delta !== null && Math.abs(delta) >= 0.5 ? ` (${fmtSigned(delta, 1)} за 2 месяца)` : '';
  if (lvl.level <= 1) {
    return ins({
      id: 'vo2-low',
      category: 'recovery',
      severity: 'info',
      title: `Кардиоформа: ${lvl.label.toLowerCase()}`,
      text: `Ваш VO₂ max — ${fmt(v.value, 1)} мл/кг/мин${deltaText}. Медиана для вашего возраста и пола — около ${fmt(lvl.p50, 0)}. Кардиоформа — один из сильнейших предикторов здоровья и долголетия.`,
      action: 'Добавьте 2 зоны-2 тренировки по 40–60 минут (можно говорить, но не петь) и одну интервальную (4×4 мин на 85–95 % пульса) в неделю.',
      link: '/heart',
    });
  }
  return ins({
    id: 'vo2-good',
    category: 'recovery',
    severity: 'good',
    title: `Кардиоформа: ${lvl.label.toLowerCase()}`,
    text: `VO₂ max ${fmt(v.value, 1)} мл/кг/мин${deltaText} — выше медианы для вашего возраста (${fmt(lvl.p50, 0)}).`,
    link: '/heart',
  });
};

const wristTemp: Rule = (c) => {
  const base = baseline(c.data, 'wrist_temp', addDays(c.ref, -1), 30, 10);
  if (!base) return null;
  const last = [c.ref, addDays(c.ref, -1)].map((d) => c.data.value('wrist_temp', d));
  if (last.some((v) => v === null)) return null;
  const dev = mean(last as number[])! - base.mean;
  if (dev < 0.5) return null;
  return ins({
    id: 'temp-high',
    category: 'recovery',
    severity: 'warning',
    title: 'Температура запястья во сне повышена',
    text: `Две последние ночи температура на ${fmt(dev, 1)} °C выше вашей нормы. Так бывает при начале простуды, после алкоголя, интенсивных тренировок или в жару.`,
    action: 'Прислушайтесь к самочувствию, больше спите и пейте; при недомогании отмените тяжёлые тренировки.',
    link: '/heart',
    priority: 12,
  });
};

// ---------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------

const stepsRule: Rule = (c) => {
  const goal = c.data.profile.goal_steps;
  const week = avg(c, 'steps', 7);
  const prev = avg(c, 'steps', 28, 7);
  if (week === null) return null;
  const out: Insight[] = [];
  if (week >= goal) {
    out.push(
      ins({
        id: 'steps-goal',
        category: 'activity',
        severity: 'good',
        title: 'Цель по шагам выполняется',
        text: `В среднем ${fmt(week)} шагов в день за неделю при цели ${fmt(goal)}.`,
        link: '/activity',
      }),
    );
  } else if (week < goal * 0.7) {
    out.push(
      ins({
        id: 'steps-low',
        category: 'activity',
        severity: 'warning',
        title: 'Мало шагов',
        text: `В среднем ${fmt(week)} шагов в день — ${fmt((week / goal) * 100)} % от цели ${fmt(goal)}.`,
        action: `Добавьте ${fmt(Math.round((goal - week) / 1000) * 1000 || 1000)} шагов: 15–20 минут прогулки после обеда или ужина заодно улучшат уровень сахара.`,
        link: '/activity',
      }),
    );
  }
  if (prev !== null && prev > 0) {
    const change = (week - prev) / prev;
    if (change <= -0.25) {
      out.push(
        ins({
          id: 'steps-drop',
          category: 'activity',
          severity: 'info',
          title: 'Активность снизилась',
          text: `За неделю ${fmt(week)} шагов в день против ${fmt(prev)} в предыдущие 4 недели (${fmtSigned(change * 100)} %).`,
          link: '/activity',
        }),
      );
    }
  }
  const st = streak(c.data, 'steps', goal);
  if (st.current >= 7) {
    out.push(
      ins({
        id: 'steps-streak',
        category: 'activity',
        severity: 'good',
        title: `Серия ${st.current} ${plural(st.current, 'день', 'дня', 'дней')} подряд`,
        text: `Каждый день не меньше ${fmt(goal)} шагов. Рекорд серии — ${st.best} ${plural(st.best, 'день', 'дня', 'дней')}.`,
        link: '/activity',
      }),
    );
  }
  return out;
};

const exerciseRule: Rule = (c) => {
  const days = dateRange(addDays(c.ref, -6), c.ref);
  const vals = days.map((d) => c.data.value('exercise_min', d));
  if (vals.filter((v) => v !== null).length < 5) return null;
  const total = vals.reduce<number>((a, v) => a + (v ?? 0), 0);
  if (total >= 150) {
    return ins({
      id: 'who-ok',
      category: 'activity',
      severity: 'good',
      title: 'Норма ВОЗ по активности выполнена',
      text: `${fmt(total)} минут активной нагрузки за неделю при рекомендации 150–300 минут.`,
      link: '/activity',
    });
  }
  return ins({
    id: 'who-low',
    category: 'activity',
    severity: 'warning',
    title: 'Мало активных минут',
    text: `${fmt(total)} минут активной нагрузки за неделю. ВОЗ рекомендует минимум 150 минут умеренной или 75 минут интенсивной активности.`,
    action: `Не хватает ${fmt(150 - total)} минут — это ${fmt(Math.ceil((150 - total) / 30))} быстрых прогулки по 30 минут.`,
    link: '/activity',
  });
};

const weekendRule: Rule = (c) => {
  const from = addDays(c.ref, -55);
  const s = c.data.series('steps', from, c.ref);
  if (s.length < 40) return null;
  const wk = mean(s.filter((p) => isoWeekday(p.date) < 6).map((p) => p.value));
  const we = mean(s.filter((p) => isoWeekday(p.date) >= 6).map((p) => p.value));
  if (!wk || !we) return null;
  if (we < wk * 0.7) {
    return ins({
      id: 'weekend-low',
      category: 'activity',
      severity: 'info',
      title: 'Пассивные выходные',
      text: `По выходным вы проходите ${fmt(we)} шагов против ${fmt(wk)} в будни (${fmtSigned(((we - wk) / wk) * 100)} %).`,
      action: 'Запланируйте на выходные прогулку, велосипед или игру с друзьями.',
      link: '/activity',
    });
  }
  return null;
};

const daylightRule: Rule = (c) => {
  const d = avg(c, 'daylight_min', 14);
  if (d === null || c.data.series('daylight_min', addDays(c.ref, -13), c.ref).length < 7) return null;
  if (d >= 20) return null;
  return ins({
    id: 'daylight-low',
    category: 'activity',
    severity: 'info',
    title: 'Мало дневного света',
    text: `В среднем ${fmt(d)} минут на дневном свету в день. Утренний свет синхронизирует циркадные ритмы и улучшает сон и настроение.`,
    action: 'Выходите на улицу на 15–30 минут в первой половине дня — даже в пасмурную погоду света там в разы больше, чем в помещении.',
    link: '/activity',
  });
};

const ringsRule: Rule = (c) => {
  const r = ringClosure(c.data, addDays(c.ref, -6), c.ref);
  if (r.days < 5 || r.all === null) return null;
  if (r.all >= 6 / 7) {
    return ins({
      id: 'rings-all',
      category: 'activity',
      severity: 'good',
      title: 'Кольца закрываются',
      text: `Все три кольца закрыты в ${fmt(r.all * r.days)} из ${r.days} дней недели.`,
      link: '/activity',
    });
  }
  return null;
};

// ---------------------------------------------------------------------------
// Body
// ---------------------------------------------------------------------------

const weightRule: Rule = (c) => {
  const w = analyzeWeight(c.data);
  if (w.current === null || w.weeklyRate === null || !w.latest) return null;
  if (dayNum(c.ref) - dayNum(w.latest.date) > 21) {
    return ins({
      id: 'weight-stale',
      category: 'body',
      severity: 'info',
      title: 'Давно не было взвешиваний',
      text: `Последнее взвешивание — ${fmtDate(w.latest.date, 'long')}.`,
      action: 'Взвешивайтесь утром натощак хотя бы 3–4 раза в неделю: тренд по частым замерам гораздо точнее.',
      link: '/body',
    });
  }
  const pct = w.weeklyRatePct ?? 0;
  const goal = w.goal;
  const wantsLoss = goal !== null && goal < w.current - 0.5;
  const wantsGain = goal !== null && goal > w.current + 0.5;
  const rateText = `${fmtSigned(w.weeklyRate, 2)} кг в неделю (${fmtSigned(pct, 1)} % веса)`;
  if (pct < -1) {
    return ins({
      id: 'weight-fast-loss',
      category: 'body',
      severity: 'warning',
      title: 'Слишком быстрое снижение веса',
      text: `Тренд веса: ${rateText}. При потере больше 1 % веса в неделю растёт риск потери мышц, усталости и срыва.`,
      action: 'Добавьте 200–300 ккал в день, держите белок 1,6–2,2 г/кг и продолжайте силовые тренировки.',
      link: '/body',
    });
  }
  if (wantsLoss && w.weeklyRate > 0.1) {
    return ins({
      id: 'weight-wrong-way',
      category: 'body',
      severity: 'warning',
      title: 'Вес растёт, а цель — снижение',
      text: `Тренд веса: ${rateText}, цель — ${fmt(goal, 1)} кг.`,
      action: 'Сверьте калорийность с расходом на странице «Питание»: для снижения на 0,5 кг в неделю нужен дефицит около 550 ккал в день.',
      link: '/nutrition',
    });
  }
  if (wantsGain && w.weeklyRate < -0.1) {
    return ins({
      id: 'weight-wrong-way-gain',
      category: 'body',
      severity: 'warning',
      title: 'Вес снижается, а цель — набор',
      text: `Тренд веса: ${rateText}, цель — ${fmt(goal, 1)} кг.`,
      action: 'Добавьте 300–400 ккал в день, в основном за счёт углеводов вокруг тренировок.',
      link: '/nutrition',
    });
  }
  if (w.projection && w.projection.days > 0) {
    return ins({
      id: 'weight-on-track',
      category: 'body',
      severity: 'good',
      title: 'Движение к цели по весу',
      text: `Тренд: ${rateText}. При таком темпе цель ${fmt(goal, 1)} кг будет достигнута около ${fmtDate(w.projection.date, 'long')}.`,
      link: '/body',
    });
  }
  if (Math.abs(w.weeklyRate) < 0.1 && (wantsLoss || wantsGain)) {
    return ins({
      id: 'weight-flat',
      category: 'body',
      severity: 'info',
      title: 'Вес стоит на месте',
      text: `Тренд ${rateText}, до цели ${fmt(Math.abs((goal ?? 0) - w.current), 1)} кг.`,
      action: wantsLoss ? 'Уменьшите калорийность на 300 ккал или добавьте 3–4 тысячи шагов в день.' : 'Добавьте 300 ккал в день.',
      link: '/body',
    });
  }
  return null;
};

// ---------------------------------------------------------------------------
// Nutrition
// ---------------------------------------------------------------------------

const nutritionRule: Rule = (c) => {
  const from = addDays(c.ref, -13);
  const n = summarizeNutrition(c.data, from, c.ref);
  if (n.loggedDays < 5) return null;
  const out: Insight[] = [];
  if (n.coverage < 0.7) {
    out.push(
      ins({
        id: 'food-coverage',
        category: 'nutrition',
        severity: 'info',
        title: 'Пропуски в дневнике питания',
        text: `За 2 недели заполнено ${n.loggedDays} из ${n.days} дней. Пропуски снижают точность расчёта калорий и расхода энергии.`,
        action: 'Вносите хотя бы основные приёмы пищи — даже приблизительные записи лучше пропусков.',
        link: '/nutrition',
      }),
    );
  }
  const trainingDays = c.data.workoutsBetween(from, c.ref).length;
  if (n.proteinPerKg !== null) {
    if (n.proteinPerKg < NUTRIENT_TARGETS.proteinPerKgMin && trainingDays >= 3) {
      const w = c.data.latest('weight')?.value;
      out.push(
        ins({
          id: 'protein-low',
          category: 'nutrition',
          severity: 'warning',
          title: 'Белка мало для тренировок',
          text: `В среднем ${fmt(n.proteinPerKg, 1)} г белка на кг веса (${fmt(n.protein)} г в день). Для роста и сохранения мышц при силовых нагрузках рекомендуют 1,6–2,2 г/кг.`,
          action: w ? `Цель — ${fmt(w * 1.6)}–${fmt(w * 2)} г в день: добавьте 25–40 г белка в каждый приём пищи (творог, яйца, мясо, рыба, бобовые).` : undefined,
          link: '/nutrition',
        }),
      );
    } else if (n.proteinPerKg >= NUTRIENT_TARGETS.proteinPerKgMin) {
      out.push(
        ins({
          id: 'protein-ok',
          category: 'nutrition',
          severity: 'good',
          title: 'Белка достаточно',
          text: `${fmt(n.proteinPerKg, 1)} г/кг в день — в рекомендуемом диапазоне для активных людей.`,
          link: '/nutrition',
        }),
      );
    }
  }
  if (n.fiber !== null && n.fiber < NUTRIENT_TARGETS.fiberMin) {
    out.push(
      ins({
        id: 'fiber-low',
        category: 'nutrition',
        severity: 'info',
        title: 'Мало клетчатки',
        text: `${fmt(n.fiber)} г в день при норме от ${NUTRIENT_TARGETS.fiberMin} г.`,
        action: 'Овощи, ягоды, цельнозерновые, бобовые и отруби — простые способы добрать клетчатку.',
        link: '/nutrition',
      }),
    );
  }
  if (n.sugar !== null && n.sugar > NUTRIENT_TARGETS.sugarMax) {
    out.push(
      ins({
        id: 'sugar-high',
        category: 'nutrition',
        severity: 'info',
        title: 'Много сахара',
        text: `${fmt(n.sugar)} г сахара в день (рекомендация ВОЗ — до ${NUTRIENT_TARGETS.sugarMax} г, а лучше до 25 г добавленного сахара).`,
        link: '/nutrition',
      }),
    );
  }
  if (n.sodium !== null && n.sodium > 2300) {
    out.push(
      ins({
        id: 'sodium-high',
        category: 'nutrition',
        severity: 'info',
        title: 'Много соли',
        text: `${fmt(n.sodium)} мг натрия в день (ВОЗ — до 2000 мг).`,
        link: '/nutrition',
      }),
    );
  }
  return out;
};

const tdeeRule: Rule = (c) => {
  const t = adaptiveTdee(c.data, c.ref);
  if (!t) return null;
  const w = c.data.latest('weight')?.value;
  const goal = c.data.profile.goal_weight_kg;
  const deviceOut = c.data.avg('energy_out', addDays(c.ref, -(t.windowDays - 1)), c.ref);
  const suspicious = isTdeeSuspicious(t, deviceOut);
  const floor = calorieFloor(c.data, w ?? null);
  const round50 = (x: number) => Math.round(x / 50) * 50;
  let action: string | undefined;
  if (suspicious) {
    action = `Расход по данным часов — около ${fmt(round50(deviceOut!))} ккал. Такая разница обычно означает, что в дневник попадает не вся еда (перекусы, напитки, масло). Перед изменением калорийности проверьте полноту записей.`;
  } else if (goal && w && goal < w - 0.5) {
    const target = round50(caloriesForRate(t.tdee, -0.5));
    action =
      target >= floor
        ? `Для снижения на 0,5 кг в неделю: около ${fmt(target)} ккал в день.`
        : `Темп −0,5 кг в неделю потребует меньше ${fmt(floor)} ккал — это ниже безопасного минимума. Держите не меньше ${fmt(floor)} ккал и добавьте активность.`;
  } else if (goal && w && goal > w + 0.5) action = `Для набора 0,25 кг в неделю: около ${fmt(round50(caloriesForRate(t.tdee, 0.25)))} ккал в день.`;
  return ins({
    id: 'tdee',
    category: 'nutrition',
    severity: suspicious ? 'warning' : 'info',
    title: suspicious ? 'Дневник питания, похоже, неполный' : `Ваш расход ≈ ${fmt(Math.round(t.tdee / 10) * 10)} ккал в день`,
    text: `По весу и записям питания за ${t.windowDays} дней: в среднем ${fmt(t.intake)} ккал в день, тренд веса ${fmtSigned(t.weightChange, 1)} кг — отсюда расход около ${fmt(Math.round(t.tdee / 10) * 10)} ккал. Точность: ${t.confidence === 'high' ? 'высокая' : t.confidence === 'medium' ? 'средняя' : 'низкая'}.`,
    action,
    link: '/nutrition',
    priority: 5,
  });
};

// ---------------------------------------------------------------------------
// Training
// ---------------------------------------------------------------------------

const trainingFrequency: Rule = (c) => {
  const goal = c.data.profile.goal_workouts_per_week;
  const last7 = c.data.workoutsBetween(addDays(c.ref, -6), c.ref).filter((w) => (w.duration_min ?? 0) >= 15).length;
  const strength = c.data.workouts.filter((w) => w.activity_type === 'strength' || w.activity_type === 'functional_strength');
  const out: Insight[] = [];
  const last = strength.at(-1);
  const recentCount = strength.filter((w) => w.date > addDays(c.ref, -56)).length;
  if (last && recentCount >= 4) {
    const gap = dayNum(c.ref) - dayNum(last.date);
    if (gap >= 8) {
      out.push(
        ins({
          id: 'strength-gap',
          category: 'training',
          severity: 'info',
          title: `${gap} ${plural(gap, 'день', 'дня', 'дней')} без силовой`,
          text: `Последняя силовая тренировка — ${fmtDate(last.date, 'long')}. После 2 недель перерыва сила начинает заметно снижаться.`,
          action: 'Даже короткая тренировка на 30–40 минут с основными упражнениями сохранит прогресс.',
          link: '/training',
        }),
      );
    }
  }
  if (goal > 0 && c.data.workouts.length >= 5) {
    if (last7 >= goal) {
      out.push(
        ins({
          id: 'workouts-goal',
          category: 'training',
          severity: 'good',
          title: 'План тренировок выполнен',
          text: `${last7} ${plural(last7, 'тренировка', 'тренировки', 'тренировок')} за последние 7 дней при цели ${goal}.`,
          link: '/training',
        }),
      );
    }
  }
  return out;
};

const muscleBalance: Rule = (c) => {
  const from = addDays(c.ref, -27);
  if (c.data.setsBetween(from, c.ref).length < 40) return null;
  const vol = muscleWeeklySets(c.data, from, c.ref);
  const by = new Map(vol.map((v) => [v.group, v]));
  const out: Insight[] = [];
  const max = Math.max(...vol.map((v) => v.setsPerWeek));
  const neglected = MAJOR_GROUPS.filter((g) => (by.get(g)?.setsPerWeek ?? 0) < 4);
  if (neglected.length && max >= 10) {
    out.push(
      ins({
        id: 'muscle-neglected',
        category: 'training',
        severity: 'warning',
        title: 'Дисбаланс мышечных групп',
        text: `За 4 недели почти не нагружались: ${neglected.map((g) => `${MUSCLE_LABELS[g].toLowerCase()} (${fmt(by.get(g)?.setsPerWeek ?? 0, 1)} подх./нед.)`).join(', ')} — при ${fmt(max, 0)} подходах в неделю на самую нагруженную группу.`,
        action: 'Для роста нужно 10–20 рабочих подходов на группу в неделю. Добавьте 2–3 упражнения на отстающие группы.',
        link: '/training',
        priority: 5,
      }),
    );
  }
  const sum = (groups: string[]) => groups.reduce((a, g) => a + (by.get(g as never)?.directSetsPerWeek ?? 0), 0);
  let push = 0;
  let pull = 0;
  for (const s of c.data.setsBetween(from, c.ref)) {
    if (s.set_type === 'warmup') continue;
    const mv = movementOf(s.exercise);
    if (mv === 'push') push++;
    else if (mv === 'pull') pull++;
  }
  if (pull > 0 && push / pull > 1.5) {
    out.push(
      ins({
        id: 'push-pull',
        category: 'training',
        severity: 'warning',
        title: 'Жимов больше, чем тяг',
        text: `Соотношение жимовых и тяговых подходов за 4 недели — ${fmt(push / pull, 1)} : 1 (${push} против ${pull}). Перекос в сторону жимов нагружает плечевой сустав и портит осанку.`,
        action: 'Держите тяги и жимы примерно 1 : 1: добавьте тягу в наклоне, тягу верхнего блока или face pull.',
        link: '/training',
      }),
    );
  }
  const legs = sum(LEG_GROUPS);
  const totalDirect = vol.reduce((a, v) => a + v.directSetsPerWeek, 0);
  if (totalDirect > 20 && legs / totalDirect < 0.15 && !neglected.some((g) => LEG_GROUPS.includes(g))) {
    out.push(
      ins({
        id: 'legs-low',
        category: 'training',
        severity: 'info',
        title: 'Мало работы на ноги',
        text: `На ноги приходится лишь ${fmt((legs / totalDirect) * 100)} % подходов.`,
        link: '/training',
      }),
    );
  }
  return out;
};

const prRule: Rule = (c) => {
  const prs = personalRecords(c.data, addDays(c.ref, -13), c.ref);
  if (!prs.length) return null;
  const top = prs.slice(0, 3).map((p) => `${p.exercise} — ${fmt(p.weight, 1)} кг × ${fmt(p.reps)}`);
  return ins({
    id: 'prs',
    category: 'training',
    severity: 'good',
    title: `${prs.length} ${plural(prs.length, 'новый рекорд', 'новых рекорда', 'новых рекордов')} за 2 недели`,
    text: top.join('; ') + (prs.length > 3 ? ' и другие.' : '.'),
    link: '/training',
    priority: 6,
  });
};

const plateauRule: Rule = (c) => {
  const stalled = exerciseSummaries(c.data, addDays(c.ref, -41), c.ref).filter((e) => e.plateau && e.muscle !== 'cardio');
  if (!stalled.length) return null;
  return ins({
    id: 'plateau',
    category: 'training',
    severity: 'info',
    title: 'Плато в упражнениях',
    text: `Без роста оценочного максимума больше 6 недель: ${stalled.slice(0, 4).map((e) => e.name).join(', ')}.`,
    action: 'Попробуйте разгрузочную неделю (−40 % объёма), смену диапазона повторений (например, 5×5 вместо 3×10) или вариацию упражнения.',
    link: '/training',
  });
};

const loadRule: Rule = (c) => {
  const a = acwr(c.data, c.ref);
  if (!a) return null;
  if (a.ratio > 1.5) {
    return ins({
      id: 'acwr-high',
      category: 'training',
      severity: 'warning',
      title: 'Резкий рост нагрузки',
      text: `Нагрузка за неделю в ${fmt(a.ratio, 1)} раза выше вашей средней за месяц. Скачки больше 1,5× связаны с повышенным риском травм и перетренированности.`,
      action: 'Наращивайте недельную нагрузку постепенно — не больше чем на 10–20 % в неделю.',
      link: '/training',
      priority: 6,
    });
  }
  return null;
};

// ---------------------------------------------------------------------------
// Patterns: correlations and journal tags
// ---------------------------------------------------------------------------

const correlationRule: Rule = (c) => {
  const found = discoverCorrelations(c.data, addDays(c.ref, -179), c.ref, 0.3, 25).slice(0, 3);
  return found.map((f) =>
    ins({
      id: `corr-${f.x}-${f.y}-${f.lag}`,
      category: 'patterns',
      severity: 'info',
      title: f.text,
      text: `Корреляция r = ${fmt(f.r, 2)} по ${f.n} дням. Это связь, а не обязательно причина — но её стоит проверить на себе.`,
      link: `/insights?x=${f.x}&y=${f.y}&lag=${f.lag}`,
      priority: Math.round(Math.abs(f.r) * 10) - 20,
    }),
  );
};

const tagRule: Rule = (c) => {
  const impacts = tagImpacts(c.data, addDays(c.ref, -179), c.ref);
  const out: Insight[] = [];
  for (const t of impacts) {
    const strong = t.effects.filter((e) => Math.abs(e.diffPct) >= 8 && e.better !== null).sort((a, b) => Math.abs(b.diffPct) - Math.abs(a.diffPct));
    if (!strong.length) continue;
    const e = strong[0];
    out.push(
      ins({
        id: `tag-${t.tag}`,
        category: 'patterns',
        severity: e.better ? 'good' : 'info',
        title: `«${t.label}» → ${metricMeta(e.metric).label.toLowerCase()} ${fmtSigned(e.diffPct)} %`,
        text: `После дней с отметкой «${t.label}» (${t.taggedDays} раз) показатель «${e.label.toLowerCase()}» в среднем ${fmt(e.with, 1)} против ${fmt(e.without, 1)} в остальные дни.`,
        link: '/journal',
        priority: Math.round(Math.abs(e.diffPct) / 5) - 15,
      }),
    );
  }
  return out;
};

// ---------------------------------------------------------------------------
// Reference ranges: deviations the rules above do not cover
// ---------------------------------------------------------------------------

/** Norms with a dedicated rule above. */
const COVERED_NORMS = new Set(['hrv', 'vo2max', 'sleep_duration', 'sleep_deep', 'sleep_efficiency', 'sleep_regularity', 'steps', 'exercise_week', 'daylight', 'protein_per_kg', 'fiber', 'sugar', 'sodium']);

const NORM_CATEGORY: Record<NormGroup, InsightCategory> = {
  heart: 'recovery',
  sleep: 'sleep',
  activity: 'activity',
  body: 'body',
  nutrition: 'nutrition',
  hearing: 'activity',
  mobility: 'activity',
};

const normsRule: Rule = (c) =>
  evaluateNorms(c.data, lastDays(c.ref, 30))
    .results.filter((r) => !COVERED_NORMS.has(r.key) && !r.unreliable && isDeviation(r.zone.tone))
    .map((r) =>
      ins({
        id: `norm-${r.key}`,
        category: NORM_CATEGORY[r.group],
        severity: r.zone.tone === 'severe' ? 'critical' : r.zone.tone === 'bad' ? 'warning' : 'info',
        title: `${r.label}: ${r.zone.label.toLowerCase()}`,
        text: `${r.display}${r.unit ? ` ${r.unit}` : ''} (${r.basis}). ${r.reference}.`,
        action: r.tips[0],
        link: `/norms#norm-${r.key}`,
      }),
    );

// ---------------------------------------------------------------------------
// Self-experiments
// ---------------------------------------------------------------------------

const experimentsRule: Rule = (c) =>
  c.experiments.flatMap((e) => {
    const a = analyzeExperiment(c.data, e, c.ref);
    if (a.state === 'done' && dayNum(c.ref) - dayNum(a.rule.to) <= 7) {
      return [
        ins({
          id: `experiment-${e.id}`,
          category: 'patterns',
          severity: a.results.some((r) => r.verdict === 'better') ? 'good' : 'info',
          title: `Эксперимент «${e.title}» завершён`,
          text: summarize(a),
          link: '/experiments',
          priority: 8,
        }),
      ];
    }
    if (a.state === 'running') {
      return [
        ins({
          id: `experiment-${e.id}`,
          category: 'patterns',
          severity: 'info',
          title: `Эксперимент «${e.title}»: день ${a.day} из ${a.length}`,
          text: 'Отмечайте дни, когда правило нарушено, — они не попадут в сравнение.',
          link: '/experiments',
          priority: -10,
        }),
      ];
    }
    return [];
  });

const RULES: Rule[] = [
  freshness,
  readinessRule,
  signalsRule,
  sleepDuration,
  sleepRegularity,
  hrvTrend,
  rhrTrend,
  vo2Rule,
  wristTemp,
  stepsRule,
  exerciseRule,
  weekendRule,
  daylightRule,
  ringsRule,
  weightRule,
  nutritionRule,
  tdeeRule,
  trainingFrequency,
  muscleBalance,
  prRule,
  plateauRule,
  loadRule,
  normsRule,
  experimentsRule,
  correlationRule,
  tagRule,
];

export function generateInsights(data: HealthData, experiments: Experiment[] = []): Insight[] {
  if (data.isEmpty) return [];
  const ref = data.lastDate && data.lastDate < data.today ? data.lastDate : data.today;
  const ctx: Ctx = { data, ref, experiments };
  const out: Insight[] = [];
  for (const rule of RULES) {
    try {
      const r = rule(ctx);
      if (Array.isArray(r)) out.push(...r);
      else if (r) out.push(r);
    } catch (e) {
      console.warn('insight rule failed', rule.name, e);
    }
  }
  return out.sort((a, b) => b.priority - a.priority);
}
