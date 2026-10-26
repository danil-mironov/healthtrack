import { ArrowLeft } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { PageHeader } from '../app/AppLayout.tsx';
import { WithData, type PageCtx } from '../app/WithData.tsx';
import { ChartCard, DataTable } from '../components/charts/ChartCard.tsx';
import { C, DOMAIN } from '../components/charts/palette.ts';
import { TimeChart, legendFor, type SeriesSpec } from '../components/charts/TimeChart.tsx';
import { Card, CardTitle, EmptyState } from '../components/ui/primitives.tsx';
import { StatTile } from '../components/ui/StatTile.tsx';
import { MUSCLE_LABELS, muscleOf } from '../lib/analytics/muscles.ts';
import { exerciseSummaries, repMaxes, sessionsByExercise } from '../lib/analytics/training.ts';
import { fmt, fmtDate, fmtSigned } from '../lib/format.ts';

export default function ExercisePage() {
  const { name = '' } = useParams();
  const exercise = decodeURIComponent(name);
  return (
    <>
      <Link to="/training" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-2 hover:text-ink">
        <ArrowLeft className="size-4" /> Тренировки
      </Link>
      <PageHeader title={exercise} sub={MUSCLE_LABELS[muscleOf(exercise).primary]} period={false} />
      <WithData>{(ctx) => <Exercise {...ctx} exercise={exercise} />}</WithData>
    </>
  );
}

function Exercise({ data, exercise }: PageCtx & { exercise: string }) {
  const sessions = sessionsByExercise(data).get(exercise) ?? [];
  if (!sessions.length) {
    return (
      <Card>
        <EmptyState title="Нет подходов для этого упражнения" />
      </Card>
    );
  }
  const summary = exerciseSummaries(data, sessions[0].date, data.today).find((e) => e.name === exercise);
  const rows = sessions.map((s) => ({ date: s.date, e1rm: s.bestE1rm, top: s.topWeight, volume: s.volume || null }));
  const strengthSeries: SeriesSpec[] = [
    { key: 'top', label: 'Рабочий вес', kind: 'dot', color: C.deemph, format: (v) => `${fmt(v, 1)} кг` },
    { key: 'e1rm', label: 'Оценочный 1ПМ', kind: 'line', color: DOMAIN.training, format: (v) => `${fmt(v, 1)} кг` },
  ];
  const reps = repMaxes(sessions);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatTile label="Лучший 1ПМ" value={fmt(summary?.bestE1rm, 1)} unit="кг" foot={summary?.bestE1rmDate ? fmtDate(summary.bestE1rmDate, 'long') : undefined} />
        <StatTile label="Максимальный вес" value={fmt(summary?.bestWeight, 1)} unit="кг" />
        <StatTile label="Тренд за 12 недель" value={summary?.trendPct === null || summary?.trendPct === undefined ? '—' : `${fmtSigned(summary.trendPct, 1)} %`} foot="изменение 1ПМ в месяц" />
        <StatTile label="Тренировок" value={sessions.length} foot={`с ${fmtDate(sessions[0].date, 'long')}`} />
      </div>
      <ChartCard
        title="Прогресс"
        sub="Лучший подход каждой тренировки"
        legend={legendFor(strengthSeries)}
        table={{
          columns: [
            { key: 'date', label: 'Дата', render: (r) => fmtDate(r.date, 'weekday') },
            { key: 'top', label: 'Вес', align: 'right', render: (r) => fmt(r.top, 1) },
            { key: 'e1rm', label: '1ПМ', align: 'right', render: (r) => fmt(r.e1rm, 1) },
          ],
          rows: [...rows].reverse(),
        }}
      >
        <TimeChart rows={rows} series={strengthSeries} yFormat={(v) => fmt(v, 0)} />
      </ChartCard>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <ChartCard
          className="lg:col-span-2"
          title="Объём за тренировку"
          sub="Вес × повторы в рабочих подходах, кг"
          table={{
            columns: [
              { key: 'date', label: 'Дата', render: (r) => fmtDate(r.date) },
              { key: 'volume', label: 'Объём', align: 'right', render: (r) => fmt(r.volume) },
            ],
            rows: [...rows].reverse(),
          }}
        >
          <TimeChart rows={rows} height={180} series={[{ key: 'volume', label: 'Объём', kind: 'bar', color: DOMAIN.training, format: (v) => `${fmt(v)} кг` }]} />
        </ChartCard>
        <Card>
          <CardTitle sub="Максимальный вес для каждого числа повторений">Рекорды по повторам</CardTitle>
          {reps.length ? (
            <DataTable
              columns={[
                { key: 'reps', label: 'Повторов', render: (r) => r.reps },
                { key: 'weight', label: 'Вес', align: 'right', render: (r) => `${fmt(r.weight, 1)} кг` },
                { key: 'date', label: 'Когда', align: 'right', render: (r) => fmtDate(r.date) },
              ]}
              rows={reps}
            />
          ) : (
            <p className="text-sm text-muted">Нет подходов с весом.</p>
          )}
        </Card>
      </div>
      <Card>
        <CardTitle>История</CardTitle>
        <DataTable
          maxHeight={480}
          columns={[
            { key: 'date', label: 'Дата', render: (s) => fmtDate(s.date, 'weekday') },
            {
              key: 'sets',
              label: 'Подходы',
              render: (s) => (
                <span className="tabular text-ink-2">
                  {s.sets.map((x) => (x.weight_kg || x.reps ? `${x.set_type === 'warmup' ? 'р ' : ''}${fmt(x.weight_kg, 1)}×${fmt(x.reps)}` : '')).filter(Boolean).join(' · ')}
                </span>
              ),
            },
            { key: 'e1rm', label: '1ПМ', align: 'right', render: (s) => fmt(s.bestE1rm, 1) },
          ]}
          rows={[...sessions].reverse()}
        />
      </Card>
    </div>
  );
}
