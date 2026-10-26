import { addDays, dateRange } from '@shared/time.ts';
import { PageHeader } from '../app/AppLayout.tsx';
import { NoPeriodData, WithData, type PageCtx } from '../app/WithData.tsx';
import { ChartCard } from '../components/charts/ChartCard.tsx';
import { C, DOMAIN } from '../components/charts/palette.ts';
import { TimeChart, legendFor, type SeriesSpec } from '../components/charts/TimeChart.tsx';
import { BodySignals } from '../components/domain/BodySignals.tsx';
import { MetricMini } from '../components/domain/charts.tsx';
import { Card, CardTitle, StatusBadge } from '../components/ui/primitives.tsx';
import { StatTile } from '../components/ui/StatTile.tsx';
import { readinessHistory, vo2maxLevel } from '../lib/analytics/heart.ts';
import { mean, rollingMean, sd } from '../lib/analytics/stats.ts';
import { dailyRows } from '../lib/data/rows.ts';
import { fmt, fmtDate } from '../lib/format.ts';

export default function HeartPage() {
  return (
    <>
      <PageHeader title="Сердце и восстановление" sub="Пульс покоя, вариабельность, кардиоформа и готовность к нагрузке" />
      <WithData>{(ctx) => <Heart {...ctx} />}</WithData>
    </>
  );
}

function Heart({ data, range, prev }: PageCtx) {
  const { from, to } = range;
  const vo2 = data.latest('vo2max', to);
  const level = vo2 ? vo2maxLevel(vo2.value, data.age(), data.profile.sex) : null;
  const rhrAvg = data.avg('resting_hr', from, to);
  const rhrPrev = data.avg('resting_hr', prev.from, prev.to);
  const hrvAvg = data.avg('hrv', from, to);
  const hrvPrev = data.avg('hrv', prev.from, prev.to);
  const readinessRows = readinessHistory(data, range.days > 120 ? addDays(to, -119) : from, to).map((p) => ({ date: p.date, v: p.value }));

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
        <StatTile label="Пульс в покое" value={fmt(rhrAvg)} unit="уд/мин" delta={{ value: rhrAvg !== null && rhrPrev !== null ? rhrAvg - rhrPrev : null, decimals: 1, better: 'down', vs: 'к пред. периоду' }} />
        <StatTile label="HRV (SDNN)" value={fmt(hrvAvg)} unit="мс" delta={{ value: hrvAvg !== null && hrvPrev !== null ? hrvAvg - hrvPrev : null, decimals: 1, better: 'up', vs: 'к пред. периоду' }} />
        <StatTile label="VO₂ max" value={fmt(vo2?.value, 1)} unit="мл/кг/мин" foot={level ? level.label : undefined} />
        <StatTile label="Пульс при ходьбе" value={fmt(data.avg('walking_hr', from, to))} unit="уд/мин" />
        <StatTile label="Восстановление за 1 мин" value={fmt(data.latest('hr_recovery', to)?.value)} unit="уд/мин" foot="после тренировки, больше — лучше" />
        <StatTile label="Готовность в среднем" value={fmt(mean(readinessRows.map((r) => r.v)))} unit="/100" />
      </div>

      <BodySignals data={data} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <BaselineChart data={data} from={from} to={to} metric="resting_hr" title="Пульс в покое" unit="уд/мин" better="down" />
        <BaselineChart data={data} from={from} to={to} metric="hrv" title="Вариабельность пульса (HRV)" unit="мс" better="up" />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ChartCard
          title="Готовность к нагрузке"
          sub="HRV и пульс покоя относительно вашей нормы, сон и вчерашняя нагрузка"
          table={{
            columns: [
              { key: 'date', label: 'Дата', render: (r) => fmtDate(r.date, 'weekday') },
              { key: 'v', label: 'Готовность', align: 'right', render: (r) => fmt(r.v) },
            ],
            rows: [...readinessRows].reverse(),
          }}
        >
          {readinessRows.length ? (
            <TimeChart
              rows={readinessRows}
              yDomain={[0, 100]}
              series={[{ key: 'v', label: 'Готовность', kind: readinessRows.length > 60 ? 'line' : 'bar', color: DOMAIN.heart, format: (v) => `${fmt(v)}/100` }]}
              bands={[{ y1: 67, y2: 100, opacity: 0.06 }]}
            />
          ) : (
            <NoPeriodData what="данных HRV и сна" />
          )}
        </ChartCard>
        <Vo2Card data={data} from={from} to={to} />
      </div>

      <HrRangeChart data={data} from={range.days > 120 ? addDays(to, -119) : from} to={to} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <MetricMini data={data} from={from} to={to} metric="walking_hr" title="Средний пульс при ходьбе" unit="уд/мин" color={DOMAIN.heart} />
        <MetricMini data={data} from={from} to={to} metric="walking_speed" title="Скорость ходьбы" unit="км/ч" color={DOMAIN.heart} decimals={1} />
        <MetricMini data={data} from={from} to={to} metric="walking_asymmetry" title="Асимметрия ходьбы" unit="%" color={DOMAIN.heart} decimals={1} sub="Меньше — лучше; рост может говорить о травме" />
      </div>
    </div>
  );
}

/** Daily values, 7-day average and the personal normal range (mean ± 1 SD over 60 days). */
function BaselineChart({ data, from, to, metric, title, unit, better }: { data: PageCtx['data']; from: string; to: string; metric: string; title: string; unit: string; better: 'up' | 'down' }) {
  const rows = dailyRows(data, from, to, { v: metric });
  const ext = data.dense(metric, dateRange(addDays(from, -6), to));
  const rolled = rollingMean(ext, 7, 3).slice(6);
  rows.forEach((r, i) => (r.avg7 = rolled[i]));
  const base = data.series(metric, addDays(to, -59), to).map((p) => p.value);
  const m = mean(base);
  const s = sd(base);
  const series: SeriesSpec[] = [
    { key: 'v', label: 'За день', kind: 'dot', color: C.deemph, format: (v) => `${fmt(v)} ${unit}` },
    { key: 'avg7', label: 'Среднее за 7 дней', kind: 'line', color: DOMAIN.heart, format: (v) => `${fmt(v, 1)} ${unit}` },
  ];
  const has = rows.some((r) => r.v !== null);
  return (
    <ChartCard
      title={title}
      sub={m !== null && s !== null ? `Ваша норма за 60 дней: ${fmt(m)} ± ${fmt(s)} ${unit} (зелёная зона) · ${better === 'down' ? 'ниже' : 'выше'} — лучше` : undefined}
      legend={legendFor(series)}
      table={{
        columns: [
          { key: 'date', label: 'Дата', render: (r) => fmtDate(r.date, 'weekday') },
          { key: 'v', label: unit, align: 'right', render: (r) => fmt(r.v as number | null) },
          { key: 'avg7', label: 'Ср. 7 дн.', align: 'right', render: (r) => fmt(r.avg7 as number | null, 1) },
        ],
        rows: rows.filter((r) => r.v !== null).reverse(),
      }}
    >
      {has ? <TimeChart rows={rows} series={series} bands={m !== null && s !== null ? [{ y1: m - s, y2: m + s }] : undefined} /> : <NoPeriodData />}
    </ChartCard>
  );
}

function Vo2Card({ data, from, to }: { data: PageCtx['data']; from: string; to: string }) {
  const series = data.series('vo2max');
  const rows = series.filter((p) => p.date >= from && p.date <= to).map((p) => ({ date: p.date, v: p.value }));
  const latest = series.at(-1);
  const level = latest ? vo2maxLevel(latest.value, data.age(), data.profile.sex) : null;
  return (
    <Card>
      <CardTitle
        sub={level ? `Медиана для вашего возраста и пола — ${fmt(level.p50, 0)}; 75-й перцентиль — ${fmt(level.p75, 0)}` : 'Оценка кардиоформы по данным Apple Watch'}
        right={level ? <StatusBadge tone={level.level >= 2 ? 'good' : level.level === 1 ? 'warning' : 'serious'}>{level.label}</StatusBadge> : undefined}
      >
        VO₂ max
      </CardTitle>
      {rows.length ? (
        <TimeChart
          rows={rows}
          height={200}
          series={[{ key: 'v', label: 'VO₂ max', kind: 'line', color: DOMAIN.heart, format: (v) => `${fmt(v, 1)} мл/кг/мин` }]}
          yFormat={(v) => fmt(v, 0)}
          goal={level ? { value: level.p50, label: 'медиана' } : undefined}
        />
      ) : (
        <NoPeriodData what="измерений VO₂ max" />
      )}
      <p className="mt-2 text-xs text-muted">Watch оценивает VO₂ max на прогулках и пробежках на улице. Нормы — реестр FRIEND, приблизительно.</p>
    </Card>
  );
}

function HrRangeChart({ data, from, to }: { data: PageCtx['data']; from: string; to: string }) {
  const rows = dateRange(from, to)
    .map((date) => {
      const p = data.point('heart_rate', date);
      return p && p.min !== null && p.max !== null ? { date, range: [p.min, p.max] as [number, number], avg: p.value } : null;
    })
    .filter((x): x is { date: string; range: [number, number]; avg: number } => x !== null);
  const series: SeriesSpec[] = [
    { key: 'range', label: 'Минимум – максимум', kind: 'range', color: C.deemph, format: (v) => `${fmt(v)}` },
    { key: 'avg', label: 'Средний', kind: 'dot', color: DOMAIN.heart, format: (v) => `${fmt(v)} уд/мин` },
  ];
  return (
    <ChartCard
      title="Пульс за день"
      sub="Диапазон от минимального до максимального и средний пульс"
      legend={legendFor(series)}
      table={{
        columns: [
          { key: 'date', label: 'Дата', render: (r) => fmtDate(r.date, 'weekday') },
          { key: 'min', label: 'Мин', align: 'right', render: (r) => fmt(r.range[0]) },
          { key: 'avg', label: 'Сред.', align: 'right', render: (r) => fmt(r.avg) },
          { key: 'max', label: 'Макс', align: 'right', render: (r) => fmt(r.range[1]) },
        ],
        rows: [...rows].reverse(),
      }}
    >
      {rows.length ? <TimeChart rows={rows} series={series} /> : <NoPeriodData what="данных пульса" />}
    </ChartCard>
  );
}
