import { addDays } from '@shared/time.ts';
import { PageHeader } from '../app/AppLayout.tsx';
import { WithData, type PageCtx, NoPeriodData } from '../app/WithData.tsx';
import { CalendarHeatmap } from '../components/charts/CalendarHeatmap.tsx';
import { ChartCard } from '../components/charts/ChartCard.tsx';
import { HBarList } from '../components/charts/HBarList.tsx';
import { C, DOMAIN, RING_COLORS } from '../components/charts/palette.ts';
import { TimeChart, legendFor, type SeriesSpec } from '../components/charts/TimeChart.tsx';
import { MetricMini, StepsChart } from '../components/domain/charts.tsx';
import { Card, CardTitle, Meter } from '../components/ui/primitives.tsx';
import { StatTile } from '../components/ui/StatTile.tsx';
import { WEEKDAYS, ringClosure, streak, weekdayProfile } from '../lib/analytics/activity.ts';
import { pctChange } from '../lib/analytics/stats.ts';
import { addRolling, dailyRows, rangeText, weeklyRows } from '../lib/data/rows.ts';
import { fmt, fmtDate, fmtPct } from '../lib/format.ts';

export default function ActivityPage() {
  return (
    <>
      <PageHeader title="Активность" sub="Шаги, калории, кольца Apple Fitness и время на ногах" />
      <WithData>{(ctx) => <Activity {...ctx} />}</WithData>
    </>
  );
}

function Activity({ data, range, prev }: PageCtx) {
  const { from, to } = range;
  const avg = (m: string, r = range) => data.avg(m, r.from, r.to);
  const change = (m: string) => pctChange(avg(m), avg(m, prev));
  const rings = ringClosure(data, from, to);
  const st = streak(data, 'steps', data.profile.goal_steps);
  const best = data.series('steps', from, to).reduce<{ date: string; value: number } | null>((a, p) => (!a || p.value > a.value ? p : a), null);
  const weekday = weekdayProfile(data, 'steps', from, to);
  const weekly = range.days > 45;

  const energyRows = addRolling(data, dailyRows(data, from, to, { active: 'active_energy' }), 'active_energy', 'avg7');
  const energySeries: SeriesSpec[] = [
    { key: 'active', label: 'За день', kind: 'bar', color: C.deemph, format: (v) => `${fmt(v)} ккал` },
    { key: 'avg7', label: 'Среднее за 7 дней', kind: 'line', color: DOMAIN.activity, format: (v) => `${fmt(v)} ккал` },
  ];
  const exerciseWeeks = weeklyRows(data, addDays(to, -7 * 12 + 1), to, 'exercise_min', 'sum');
  const heatFrom = addDays(to, -364);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
        <StatTile label="Шагов в день" value={fmt(avg('steps'))} delta={{ value: pct(change('steps')), suffix: ' %', better: 'up', vs: 'к пред. периоду' }} />
        <StatTile label="Активных ккал в день" value={fmt(avg('active_energy'))} delta={{ value: pct(change('active_energy')), suffix: ' %', better: 'up', vs: 'к пред. периоду' }} />
        <StatTile label="Дистанция" value={fmt(data.total('distance', from, to), 0)} unit="км" foot={`≈ ${fmt(avg('distance'), 1)} км в день`} />
        <StatTile label="Минут упражнений в день" value={fmt(avg('exercise_min'))} delta={{ value: pct(change('exercise_min')), suffix: ' %', better: 'up', vs: 'к пред. периоду' }} />
        <StatTile label="Серия: цель по шагам" value={st.current} unit={`дн.`} foot={`рекорд — ${st.best} дн.${st.bestEnd ? `, до ${fmtDate(st.bestEnd)}` : ''}`} />
        <StatTile label="Лучший день" value={fmt(best?.value)} unit="шагов" foot={best ? fmtDate(best.date, 'weekday') : undefined} />
      </div>

      <StepsChart data={data} from={from} to={to} title={`Шаги ${rangeText(range.days)}`} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ChartCard
          title="Активные калории"
          legend={legendFor(energySeries)}
          table={{
            columns: [
              { key: 'date', label: 'Дата', render: (r) => fmtDate(r.date, 'weekday') },
              { key: 'active', label: 'ккал', align: 'right', render: (r) => fmt(r.active as number | null) },
            ],
            rows: [...energyRows].reverse(),
          }}
        >
          {energyRows.some((r) => r.active !== null) ? (
            <TimeChart rows={energyRows} series={energySeries} goal={data.profile.goal_active_kcal ? { value: data.profile.goal_active_kcal, label: 'цель' } : undefined} />
          ) : (
            <NoPeriodData />
          )}
        </ChartCard>
        <ChartCard
          title="Активные минуты по неделям"
          sub="Норма ВОЗ — от 150 минут умеренной активности в неделю"
          table={{
            columns: [
              { key: 'date', label: 'Неделя с', render: (r) => fmtDate(r.date) },
              { key: 'value', label: 'Минуты', align: 'right', render: (r) => fmt(r.value as number | null) },
            ],
            rows: [...exerciseWeeks].reverse(),
          }}
        >
          {exerciseWeeks.some((r) => r.value !== null) ? (
            <TimeChart
              rows={exerciseWeeks}
              series={[{ key: 'value', label: 'Минуты', kind: 'bar', color: DOMAIN.activity, format: (v) => `${fmt(v)} мин` }]}
              goal={{ value: 150, label: 'ВОЗ 150 мин' }}
              tooltipTitle={(d) => `Неделя с ${fmtDate(d)}`}
            />
          ) : (
            <NoPeriodData />
          )}
        </ChartCard>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardTitle sub="Год активности: насыщенность — доля цели по шагам">Календарь шагов</CardTitle>
          <CalendarHeatmap
            from={heatFrom}
            to={to}
            value={(d) => data.value('steps', d)}
            thresholds={[0.25, 0.5, 0.75, 1].map((k) => k * data.profile.goal_steps)}
            format={(v) => `${fmt(v)} шагов`}
            legend={['меньше', 'цель и больше']}
          />
        </Card>
        <Card>
          <CardTitle sub={`Среднее количество шагов ${rangeText(range.days)}`}>По дням недели</CardTitle>
          <HBarList
            color={DOMAIN.activity}
            items={WEEKDAYS.map((d, i) => ({ key: d, label: d, value: weekday[i] ?? 0, display: weekday[i] === null ? '—' : fmt(weekday[i]) }))}
          />
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card>
          <CardTitle sub={`Доля дней, когда кольцо закрыто · ${rings.days} дн. с данными`}>Кольца Apple Fitness</CardTitle>
          {rings.days ? (
            <ul className="space-y-3">
              <RingStat label="Подвижность" value={rings.move} color={RING_COLORS.move} />
              <RingStat label="Упражнения" value={rings.exercise} color={RING_COLORS.exercise} />
              <RingStat label="С разминкой" value={rings.stand} color={RING_COLORS.stand} />
              <RingStat label="Все три кольца" value={rings.all} color="var(--ink-2)" />
            </ul>
          ) : (
            <NoPeriodData what="колец" />
          )}
        </Card>
        <MetricMini data={data} from={from} to={to} metric="daylight_min" title="Время на дневном свету" unit="мин" color={DOMAIN.activity} sub="Свет днём улучшает сон и настроение" />
        <MetricMini data={data} from={from} to={to} metric="flights" title="Пролёты лестниц" unit="прол." color={DOMAIN.activity} />
      </div>

      {weekly && <p className="text-xs text-muted">Длинные периоды показывают каждый день; наведите на столбец, чтобы увидеть точные значения.</p>}
    </div>
  );
}

function pct(v: number | null): number | null {
  return v === null ? null : v * 100;
}

function RingStat({ label, value, color }: { label: string; value: number | null; color: string }) {
  return (
    <li>
      <div className="mb-1 flex justify-between text-[13px]">
        <span className="text-ink-2">{label}</span>
        <span className="tabular font-medium text-ink">{fmtPct(value === null ? null : value * 100)}</span>
      </div>
      <Meter value={value ?? 0} color={color} label={label} />
    </li>
  );
}
