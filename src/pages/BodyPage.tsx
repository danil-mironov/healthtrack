import { addDays } from '@shared/time.ts';
import { Link } from 'react-router';
import { PageHeader } from '../app/AppLayout.tsx';
import { NoPeriodData, WithData, type PageCtx } from '../app/WithData.tsx';
import { ChartCard, DataTable } from '../components/charts/ChartCard.tsx';
import { C, DOMAIN } from '../components/charts/palette.ts';
import { TimeChart, legendFor, type SeriesSpec } from '../components/charts/TimeChart.tsx';
import { MetricMini, WeightChart } from '../components/domain/charts.tsx';
import { Card, CardTitle, Meter, StatusBadge } from '../components/ui/primitives.tsx';
import { StatTile } from '../components/ui/StatTile.tsx';
import { weeklyBuckets } from '../lib/analytics/activity.ts';
import { analyzeWeight, bmiCategory, trendAt } from '../lib/analytics/weight.ts';
import { rangeText } from '../lib/data/rows.ts';
import { fmt, fmtDate, fmtKg, fmtSigned } from '../lib/format.ts';

export default function BodyPage() {
  return (
    <>
      <PageHeader title="Тело" sub="Вес, тренд, состав тела и прогноз до цели" />
      <WithData>{(ctx) => <Body {...ctx} />}</WithData>
    </>
  );
}

function Body({ data, range }: PageCtx) {
  const w = analyzeWeight(data);
  const bmi = w.bmi ? bmiCategory(w.bmi) : null;
  const weeks = weeklyBuckets(data, 'weight', range.from, range.to).filter((b) => b.avg !== null);
  const weekRows = weeks.map((b, i) => ({
    week: b.week,
    avg: b.avg!,
    change: i > 0 ? b.avg! - weeks[i - 1].avg! : null,
    fat: data.avg('body_fat', b.week, addDays(b.week, 6)),
    n: b.days,
  }));

  // Fat vs lean mass as change from the start of the period: both share one axis and
  // small shifts stay visible (absolute 15 vs 64 kg would flatten both lines).
  const compAbs = data
    .series('body_fat', range.from, range.to)
    .map((p) => {
      const weight = data.value('weight', p.date);
      return weight ? { date: p.date, fat: (weight * p.value) / 100, lean: weight * (1 - p.value / 100) } : null;
    })
    .filter((x): x is { date: string; fat: number; lean: number } => x !== null);
  const base = compAbs[0];
  const composition = compAbs.map((c) => ({ ...c, dFat: c.fat - base.fat, dLean: c.lean - base.lean }));
  const compSeries: SeriesSpec[] = [
    { key: 'dLean', label: 'Безжировая масса', kind: 'line', color: DOMAIN.body, format: (v) => `${fmtSigned(v, 2)} кг` },
    { key: 'dFat', label: 'Жировая масса', kind: 'line', color: C.orange, format: (v) => `${fmtSigned(v, 2)} кг` },
  ];
  const last = composition.at(-1);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
        <StatTile label="Вес (тренд)" value={fmt(w.current, 1)} unit="кг" foot={w.latest ? `последнее: ${fmtKg(w.latest.value)}, ${fmtDate(w.latest.date)}` : undefined} />
        <StatTile
          label="Темп за 4 недели"
          value={fmtSigned(w.weeklyRate, 2)}
          unit="кг/нед"
          foot={w.weeklyRatePct !== null ? `${fmtSigned(w.weeklyRatePct, 1)} % веса в неделю` : undefined}
        />
        <StatTile label="За 30 дней" value={fmtSigned(w.change30, 1)} unit="кг" />
        <StatTile label="Процент жира" value={fmt(w.bodyFat?.value, 1)} unit="%" foot={w.bodyFat ? fmtDate(w.bodyFat.date) : 'нужны умные весы'} />
        <StatTile label="Безжировая масса" value={fmt(w.leanMass?.value, 1)} unit="кг" foot={w.leanMass ? fmtDate(w.leanMass.date) : undefined} />
        <StatTile label="ИМТ" value={fmt(w.bmi, 1)} foot={bmi?.label} />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <WeightChart data={data} from={range.from} to={range.to} title={`Вес ${rangeText(range.days)}`} className="lg:col-span-2" />
        <GoalCard data={data} />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ChartCard
          title="Состав тела"
          sub={last ? `Изменение с начала периода: жир ${fmtSigned(last.dFat, 1)} кг, безжировая масса ${fmtSigned(last.dLean, 1)} кг` : 'Изменение жировой и безжировой массы, кг'}
          legend={legendFor(compSeries)}
          table={{
            columns: [
              { key: 'date', label: 'Дата', render: (r) => fmtDate(r.date, 'weekday') },
              { key: 'lean', label: 'Безжировая', align: 'right', render: (r) => fmtKg(r.lean) },
              { key: 'fat', label: 'Жировая', align: 'right', render: (r) => fmtKg(r.fat) },
            ],
            rows: [...composition].reverse(),
          }}
        >
          {composition.length > 1 ? <TimeChart rows={composition} series={compSeries} yFormat={(v) => fmtSigned(v, 1)} /> : <NoPeriodData what="данных состава тела" />}
        </ChartCard>
        <MetricMini data={data} from={range.from} to={range.to} metric="body_fat" title="Процент жира" unit="%" color={DOMAIN.body} decimals={1} />
      </div>

      <Card>
        <CardTitle sub="Средний вес за неделю и изменение к предыдущей">По неделям</CardTitle>
        {weekRows.length ? (
          <DataTable
            columns={[
              { key: 'week', label: 'Неделя', render: (r) => `с ${fmtDate(r.week)}` },
              { key: 'avg', label: 'Средний вес', align: 'right', render: (r) => fmtKg(r.avg, 2) },
              { key: 'change', label: 'Изменение', align: 'right', render: (r) => (r.change === null ? '—' : `${fmtSigned(r.change, 2)} кг`) },
              { key: 'fat', label: 'Жир, %', align: 'right', render: (r) => fmt(r.fat, 1) },
              { key: 'n', label: 'Взвешиваний', align: 'right', render: (r) => r.n },
            ]}
            rows={[...weekRows].reverse()}
          />
        ) : (
          <NoPeriodData what="взвешиваний" />
        )}
      </Card>
    </div>
  );
}

function GoalCard({ data }: { data: PageCtx['data'] }) {
  const w = analyzeWeight(data);
  const goal = w.goal;
  if (!goal || w.current === null) {
    return (
      <Card>
        <CardTitle>Цель по весу</CardTitle>
        <p className="text-sm text-muted">
          Укажите целевой вес в{' '}
          <Link to="/settings" className="text-accent-ink hover:underline">
            настройках
          </Link>
          , чтобы видеть прогресс и прогноз даты.
        </p>
      </Card>
    );
  }
  // progress from the trend 90 days ago (or the first weigh-in) to the goal
  const start = trendAt(w.trend, addDays(data.today, -90)) ?? w.trend[0]?.value ?? w.current;
  const total = Math.abs(goal - start) || 1;
  const done = Math.max(0, Math.min(total, Math.abs(w.current - start) * (Math.sign(goal - start) === Math.sign(w.current - start) ? 1 : 0)));
  const left = goal - w.current;
  return (
    <Card>
      <CardTitle sub={`Старт (3 месяца назад): ${fmtKg(start)}`}>Цель: {fmtKg(goal)}</CardTitle>
      <div className="text-3xl font-semibold tracking-tight">{Math.abs(left) < 0.3 ? 'Цель достигнута' : `${fmtSigned(left, 1)} кг`}</div>
      <p className="mt-1 text-sm text-muted">{Math.abs(left) < 0.3 ? 'Держите вес в пределах ±1 кг' : 'осталось до цели'}</p>
      <Meter value={done} max={total} color={DOMAIN.body} className="mt-4" label="Прогресс к цели" />
      <div className="mt-4 space-y-2 text-sm">
        {w.projection && w.projection.days > 0 ? (
          <p>
            При текущем темпе ({fmtSigned(w.weeklyRate, 2)} кг/нед) цель будет достигнута около <span className="font-semibold">{fmtDate(w.projection.date, 'long')}</span>.
          </p>
        ) : w.weeklyRate !== null && Math.abs(left) >= 0.3 ? (
          <p className="text-ink-2">Тренд пока не ведёт к цели ({fmtSigned(w.weeklyRate, 2)} кг/нед).</p>
        ) : null}
        {w.weeklyRatePct !== null && w.weeklyRatePct < -1 && <StatusBadge tone="warning">Темп быстрее 1 % в неделю</StatusBadge>}
      </div>
    </Card>
  );
}
