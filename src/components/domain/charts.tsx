// Domain charts reused across pages.

import { dateRange, dayNum } from '@shared/time.ts';
import { metricMeta, type HealthData } from '../../lib/data/dataset.ts';
import { addRolling, dailyRows } from '../../lib/data/rows.ts';
import { fmt, fmtDate, fmtDuration, fmtKg } from '../../lib/format.ts';
import { weightTrend } from '../../lib/analytics/weight.ts';
import { ChartCard } from '../charts/ChartCard.tsx';
import { C, DOMAIN, STAGE_COLORS } from '../charts/palette.ts';
import { TimeChart, legendFor, type SeriesSpec } from '../charts/TimeChart.tsx';
import { NoPeriodData } from '../../app/WithData.tsx';

export function StepsChart({ data, from, to, className, title = 'Шаги' }: { data: HealthData; from: string; to: string; title?: string; className?: string }) {
  const rows = addRolling(data, dailyRows(data, from, to, { steps: 'steps' }), 'steps', 'avg7');
  const series: SeriesSpec[] = [
    { key: 'steps', label: 'За день', kind: 'bar', color: C.deemph, format: (v) => fmt(v) },
    { key: 'avg7', label: 'Среднее за 7 дней', kind: 'line', color: DOMAIN.activity, format: (v) => fmt(v) },
  ];
  const goal = data.profile.goal_steps;
  const hasData = rows.some((r) => r.steps !== null);
  return (
    <ChartCard
      className={className}
      title={title}
      sub={`Цель — ${fmt(goal)} в день`}
      legend={legendFor(series)}
      table={{
        columns: [
          { key: 'date', label: 'Дата', render: (r) => fmtDate(r.date, 'weekday') },
          { key: 'steps', label: 'Шаги', align: 'right', render: (r) => fmt(r.steps as number | null) },
          { key: 'avg7', label: 'Ср. 7 дн.', align: 'right', render: (r) => fmt(r.avg7 as number | null) },
        ],
        rows: [...rows].reverse(),
      }}
    >
      {hasData ? <TimeChart rows={rows} series={series} goal={{ value: goal, label: 'цель' }} /> : <NoPeriodData />}
    </ChartCard>
  );
}

export function SleepStagesChart({ data, from, to, className, title = 'Сон по стадиям' }: { data: HealthData; from: string; to: string; title?: string; className?: string }) {
  const nights = data.sleep.filter((n) => n.date >= from && n.date <= to);
  const staged = nights.some((n) => n.deep_min !== null);
  const rows = nights.map((n) =>
    staged && n.deep_min !== null
      ? {
          date: n.date,
          deep: (n.deep_min ?? 0) / 60,
          core: ((n.core_min ?? 0) + (n.unspecified_min ?? 0)) / 60,
          rem: (n.rem_min ?? 0) / 60,
          awake: (n.awake_min ?? 0) / 60,
          total: n.asleep_min / 60,
        }
      : { date: n.date, core: n.asleep_min / 60, deep: null, rem: null, awake: (n.awake_min ?? 0) / 60, total: n.asleep_min / 60 },
  );
  const h = (v: number) => fmtDuration(v * 60);
  const series: SeriesSpec[] = staged
    ? [
        { key: 'deep', label: 'Глубокий', kind: 'bar', color: STAGE_COLORS.deep, stack: 's', format: h },
        { key: 'core', label: 'Базовый', kind: 'bar', color: STAGE_COLORS.core, stack: 's', format: h },
        { key: 'rem', label: 'REM', kind: 'bar', color: STAGE_COLORS.rem, stack: 's', format: h },
        { key: 'awake', label: 'Бодрствование', kind: 'bar', color: STAGE_COLORS.awake, stack: 's', format: h },
      ]
    : [{ key: 'core', label: 'Сон', kind: 'bar', color: DOMAIN.sleep, format: h }];
  return (
    <ChartCard
      className={className}
      title={title}
      sub={`Цель — ${fmt(data.profile.goal_sleep_hours, 1)} ч сна`}
      legend={staged ? legendFor(series) : undefined}
      table={{
        columns: [
          { key: 'date', label: 'Ночь на', render: (r) => fmtDate(r.date, 'weekday') },
          { key: 'total', label: 'Сон', align: 'right', render: (r) => h(r.total) },
          ...(staged
            ? [
                { key: 'deep', label: 'Глубокий', align: 'right' as const, render: (r: (typeof rows)[number]) => (r.deep === null ? '—' : h(r.deep)) },
                { key: 'rem', label: 'REM', align: 'right' as const, render: (r: (typeof rows)[number]) => (r.rem === null ? '—' : h(r.rem)) },
              ]
            : []),
        ],
        rows: [...rows].reverse(),
      }}
    >
      {rows.length ? (
        <TimeChart
          rows={rows}
          series={series}
          yFormat={(v) => `${fmt(v)} ч`}
          goal={{ value: data.profile.goal_sleep_hours, label: 'цель' }}
          tooltipTitle={(d) => `Ночь на ${fmtDate(d, 'weekday')}`}
        />
      ) : (
        <NoPeriodData what="записей сна" />
      )}
    </ChartCard>
  );
}

/** Weigh-ins further apart than this break the trend line. */
const GAP_DAYS = 10;

export function WeightChart({ data, from, to, className, title = 'Вес' }: { data: HealthData; from: string; to: string; title?: string; className?: string }) {
  const all = data.series('weight');
  const trend = weightTrend(all);
  const rawBy = new Map(all.map((p) => [p.date, p.value]));
  // Dense daily rows keep the time axis proportional. The trend carries forward between
  // weigh-ins but breaks across long gaps, so months without data don't look like a flat line.
  const start = all.find((p) => p.date >= from)?.date ?? to;
  const rows: { date: string; raw: number | null; trend: number | null }[] = [];
  if (start < to || all.some((p) => p.date === to)) {
    let ti = 0;
    let current: { date: string; value: number } | null = null;
    for (const date of dateRange(start, to)) {
      while (ti < trend.length && trend[ti].date <= date) current = trend[ti++];
      const next = trend[ti];
      const fresh = current && dayNum(date) - dayNum(current.date) <= GAP_DAYS && (!next || dayNum(next.date) - dayNum(current.date) <= GAP_DAYS || date === current.date);
      rows.push({ date, raw: rawBy.get(date) ?? null, trend: fresh ? current!.value : null });
    }
  }
  const series: SeriesSpec[] = [
    { key: 'raw', label: 'Взвешивания', kind: 'dot', color: C.deemph, format: (v) => fmtKg(v, 1) },
    { key: 'trend', label: 'Тренд', kind: 'line', color: DOMAIN.body, connectNulls: false, format: (v) => fmtKg(v, 1) },
  ];
  const goal = data.profile.goal_weight_kg;
  return (
    <ChartCard
      className={className}
      title={title}
      sub="Точки — взвешивания, линия — сглаженный тренд (без шума воды и соли)"
      legend={legendFor(series)}
      table={{
        columns: [
          { key: 'date', label: 'Дата', render: (r) => fmtDate(r.date, 'weekday') },
          { key: 'raw', label: 'Вес', align: 'right', render: (r) => fmtKg(r.raw) },
          { key: 'trend', label: 'Тренд', align: 'right', render: (r) => fmtKg(r.trend, 2) },
        ],
        rows: rows.filter((r) => r.raw !== null).reverse(),
      }}
    >
      {rows.length ? (
        <TimeChart
          rows={rows}
          series={series}
          yFormat={(v) => fmt(v, 1)}
          goal={goal ? { value: goal, label: `цель ${fmt(goal, 1)} кг` } : undefined}
        />
      ) : (
        <NoPeriodData what="взвешиваний" />
      )}
    </ChartCard>
  );
}

/** Compact single-metric chart: bars for short ranges, a line for long ones. */
export function MetricMini({
  data,
  from,
  to,
  metric,
  title,
  unit,
  color,
  sub,
  decimals = 0,
  className,
}: {
  data: HealthData;
  from: string;
  to: string;
  metric: string;
  title: string;
  unit: string;
  color: string;
  sub?: string;
  decimals?: number;
  className?: string;
}) {
  const rows = dailyRows(data, from, to, { v: metric });
  const has = rows.some((r) => r.v !== null);
  const avg = data.avg(metric, from, to);
  // Amounts (minutes, flights) read as bars from zero; levels (SpO₂, breathing rate) as a line.
  const asBars = metricMeta(metric).periodAgg === 'sum' && dayNum(to) - dayNum(from) <= 120;
  return (
    <ChartCard
      className={className}
      title={title}
      sub={sub ?? (avg !== null ? `В среднем ${fmt(avg, decimals)} ${unit}` : undefined)}
      table={{
        columns: [
          { key: 'date', label: 'Дата', render: (r) => fmtDate(r.date, 'weekday') },
          { key: 'v', label: unit, align: 'right', render: (r) => fmt(r.v as number | null, decimals) },
        ],
        rows: rows.filter((r) => r.v !== null).reverse(),
      }}
    >
      {has ? (
        <TimeChart rows={rows} height={160} series={[{ key: 'v', label: title, kind: asBars ? 'bar' : 'line', color, format: (v) => `${fmt(v, decimals)} ${unit}` }]} />
      ) : (
        <NoPeriodData />
      )}
    </ChartCard>
  );
}
