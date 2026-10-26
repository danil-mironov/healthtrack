import { ArrowLeft } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { addDays } from '@shared/time.ts';
import { PageHeader } from '../app/AppLayout.tsx';
import { WithData, type PageCtx } from '../app/WithData.tsx';
import { ChartCard, DataTable } from '../components/charts/ChartCard.tsx';
import { legendFor } from '../components/charts/TimeChart.tsx';
import { PROGRESS_METRICS, ProgressChart, progressSeries } from '../components/domain/ExerciseProgress.tsx';
import { Card, CardTitle, EmptyState, Segmented } from '../components/ui/primitives.tsx';
import { StatTile } from '../components/ui/StatTile.tsx';
import { MUSCLE_LABELS, muscleOf } from '../lib/analytics/muscles.ts';
import {
  exerciseProgress,
  exerciseSummaries,
  progressChange,
  progressRows,
  repMaxes,
  sessionsByExercise,
  type ProgressMetric,
  type Session,
} from '../lib/analytics/training.ts';
import { fmt, fmtDate, fmtSigned, plural } from '../lib/format.ts';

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
  const reps = repMaxes(sessions);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatTile label="Лучший 1ПМ" value={fmt(summary?.bestE1rm, 1)} unit="кг" foot={summary?.bestE1rmDate ? fmtDate(summary.bestE1rmDate, 'long') : undefined} />
        <StatTile label="Максимальный вес" value={fmt(summary?.bestWeight, 1)} unit="кг" />
        <StatTile label="Тренд за 12 недель" value={summary?.trendPct === null || summary?.trendPct === undefined ? '—' : `${fmtSigned(summary.trendPct, 1)} %`} foot="изменение 1ПМ в месяц" />
        <StatTile label="Тренировок" value={sessions.length} foot={`с ${fmtDate(sessions[0].date, 'long')}`} />
      </div>
      <ProgressSection sessions={sessions} today={data.today} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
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
        <Card className="lg:col-span-2">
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
    </div>
  );
}

type Window = '3m' | '6m' | '1y' | 'all';

const WINDOWS: { value: Window; label: string; text: string; days: number | null }[] = [
  { value: '3m', label: '3 мес', text: 'за 3 месяца', days: 91 },
  { value: '6m', label: '6 мес', text: 'за полгода', days: 182 },
  { value: '1y', label: 'Год', text: 'за год', days: 365 },
  { value: 'all', label: 'Всё', text: 'за всё время', days: null },
];

const POINT_TEXT: Record<ProgressMetric, string> = {
  e1rm: 'оценочный 1ПМ лучшего подхода каждой тренировки (формула Эпли)',
  weight: 'самый тяжёлый рабочий подход каждой тренировки',
  volume: 'объём тренировки: вес × повторы рабочих подходов',
};

/** The main chart: any of 1RM / top weight / volume over a chosen window. */
function ProgressSection({ sessions, today }: { sessions: Session[]; today: string }) {
  const [metric, setMetric] = useState<ProgressMetric>('e1rm');
  // An exercise not done for half a year opens on its whole history
  const [win, setWin] = useState<Window>(() => (sessions.at(-1)!.date < addDays(today, -181) ? 'all' : '6m'));
  const points = useMemo(() => exerciseProgress(sessions, metric), [sessions, metric]);
  const w = WINDOWS.find((x) => x.value === win)!;
  const first = points[0]?.date ?? sessions[0].date;
  const from = w.days && addDays(today, -(w.days - 1)) > first ? addDays(today, -(w.days - 1)) : first;
  const rows = useMemo(() => progressRows(points, from, today), [points, from, today]);
  const change = progressChange(points, from, today);
  const m = PROGRESS_METRICS[metric];
  const series = progressSeries(metric);
  const inWindow = points.filter((p) => p.date >= from);
  return (
    <ChartCard
      title="Прогресс"
      sub={
        change
          ? `Тренд ${w.text}: ${fmtSigned(change.abs, m.decimals)} ${m.unit} (${fmtSigned(change.pct, 1)} %)${change.records ? `, ${change.records} ${plural(change.records, 'рекорд', 'рекорда', 'рекордов')}` : ''}`
          : 'Мало тренировок за период для тренда'
      }
      legend={legendFor(series)}
      table={{
        columns: [
          { key: 'date', label: 'Дата', render: (r) => fmtDate(r.date, 'weekday') },
          { key: 'value', label: m.label, align: 'right', render: (r) => `${fmt(r.value, m.decimals)}${r.pr ? ' ★' : ''}` },
          { key: 'trend', label: 'Тренд', align: 'right', render: (r) => fmt(r.trend, m.decimals) },
        ],
        rows: [...inWindow].reverse(),
      }}
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented<ProgressMetric>
          size="sm"
          ariaLabel="Показатель"
          value={metric}
          onChange={setMetric}
          options={(Object.keys(PROGRESS_METRICS) as ProgressMetric[]).map((k) => ({ value: k, label: PROGRESS_METRICS[k].label }))}
        />
        <Segmented<Window> size="sm" ariaLabel="Период" value={win} onChange={setWin} options={WINDOWS.map((x) => ({ value: x.value, label: x.label }))} />
      </div>
      {inWindow.length ? (
        <ProgressChart rows={rows} metric={metric} height={260} />
      ) : (
        <p className="py-10 text-center text-sm text-muted">За этот период тренировок нет — выберите период длиннее</p>
      )}
      <p className="mt-2 text-xs text-muted">
        Точки — {POINT_TEXT[metric]}, линия — тренд без случайных колебаний, оранжевые — новые рекорды.
      </p>
    </ChartCard>
  );
}
