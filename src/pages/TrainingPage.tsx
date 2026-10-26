import { Trophy } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { addDays, dayNum } from '@shared/time.ts';
import { PageHeader } from '../app/AppLayout.tsx';
import { NoPeriodData, WithData, type PageCtx } from '../app/WithData.tsx';
import { CalendarHeatmap } from '../components/charts/CalendarHeatmap.tsx';
import { ChartCard, DataTable } from '../components/charts/ChartCard.tsx';
import { HBarList } from '../components/charts/HBarList.tsx';
import { DOMAIN } from '../components/charts/palette.ts';
import { Sparkline } from '../components/charts/Sparkline.tsx';
import { TimeChart } from '../components/charts/TimeChart.tsx';
import { ProgressCard } from '../components/domain/ExerciseProgress.tsx';
import { WorkoutList } from '../components/domain/WorkoutList.tsx';
import { Card, CardTitle, Segmented, StatusBadge } from '../components/ui/primitives.tsx';
import { StatTile } from '../components/ui/StatTile.tsx';
import { MUSCLE_LABELS } from '../lib/analytics/muscles.ts';
import {
  acwr,
  acwrZone,
  activityMinutes,
  exerciseProgress,
  exerciseSummaries,
  muscleWeeklySets,
  personalRecords,
  progressHighlights,
  sessionsByExercise,
  weeklyTraining,
} from '../lib/analytics/training.ts';
import type { HealthData } from '../lib/data/dataset.ts';
import { fmt, fmtCompact, fmtDate, fmtDuration, fmtSigned, plural } from '../lib/format.ts';

export default function TrainingPage() {
  return (
    <>
      <PageHeader title="Тренировки" sub="Strong и Apple Watch: объём, прогресс, рекорды и баланс мышечных групп" />
      <WithData>{(ctx) => <Training {...ctx} />}</WithData>
    </>
  );
}

function Training({ data, range }: PageCtx) {
  const { from, to } = range;
  const workouts = data.workoutsBetween(from, to);
  const weeks = Math.max(1, (dayNum(to) - dayNum(from) + 1) / 7);
  const sets = data.setsBetween(from, to).filter((s) => s.set_type !== 'warmup');
  const volume = sets.reduce((a, s) => a + (s.weight_kg ?? 0) * (s.reps ?? 0), 0);
  const prs = personalRecords(data, from, to);
  const load = acwr(data, to);
  const zone = load ? acwrZone(load.ratio) : null;
  const weekly = weeklyTraining(data, range.days > 120 ? addDays(to, -7 * 26 + 1) : from, to);
  const muscles = muscleWeeklySets(data, range.days < 28 ? addDays(to, -27) : from, to);
  const types = activityMinutes(data, from, to);
  const exercises = exerciseSummaries(data, from, to).filter((e) => e.muscle !== 'cardio');
  // Progress needs a longer view than a week or a month
  const progressFrom = range.days < 84 ? addDays(to, -83) : from;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
        <StatTile label="Тренировок" value={workouts.length} foot={`${fmt(workouts.length / weeks, 1)} в неделю`} />
        <StatTile label="Время" value={fmtDuration(workouts.reduce((a, w) => a + (w.duration_min ?? 0), 0))} foot={`≈ ${fmtDuration(workouts.reduce((a, w) => a + (w.duration_min ?? 0), 0) / Math.max(1, workouts.length))} за тренировку`} />
        <StatTile label="Тоннаж" value={fmtCompact(volume)} unit="кг" foot="сумма вес × повторы" />
        <StatTile label="Рабочих подходов" value={fmt(sets.length)} foot={`${fmt(sets.length / weeks, 0)} в неделю`} />
        <StatTile label="Рекордов" value={prs.length} foot="оценочный 1ПМ или вес" />
        <StatTile label="Нагрузка 7 / 28 дней" value={load ? fmt(load.ratio, 2) : '—'} foot={zone?.label ?? 'мало данных'} />
      </div>

      <ProgressGrid data={data} from={progressFrom} to={to} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ChartCard
          title="Тоннаж по неделям"
          sub="Силовые из Strong, кг"
          table={{
            columns: [
              { key: 'week', label: 'Неделя с', render: (r) => fmtDate(r.week) },
              { key: 'sessions', label: 'Тренировок', align: 'right', render: (r) => r.sessions },
              { key: 'sets', label: 'Подходов', align: 'right', render: (r) => r.sets },
              { key: 'volume', label: 'Тоннаж, кг', align: 'right', render: (r) => fmt(r.volume) },
            ],
            rows: [...weekly].reverse(),
          }}
        >
          {weekly.some((w) => w.volume > 0) ? (
            <TimeChart
              rows={weekly.map((w) => ({ date: w.week, v: w.volume || null }))}
              series={[{ key: 'v', label: 'Тоннаж', kind: 'bar', color: DOMAIN.training, format: (v) => `${fmt(v)} кг` }]}
              tooltipTitle={(d) => `Неделя с ${fmtDate(d)}`}
            />
          ) : (
            <NoPeriodData what="силовых" />
          )}
        </ChartCard>
        <ChartCard
          title="Тренировочная нагрузка по неделям"
          sub="TRIMP: длительность × интенсивность по пульсу"
          table={{
            columns: [
              { key: 'week', label: 'Неделя с', render: (r) => fmtDate(r.week) },
              { key: 'minutes', label: 'Минут', align: 'right', render: (r) => fmt(r.minutes) },
              { key: 'load', label: 'Нагрузка', align: 'right', render: (r) => fmt(r.load) },
            ],
            rows: [...weekly].reverse(),
          }}
        >
          {weekly.some((w) => w.load > 0) ? (
            <TimeChart
              rows={weekly.map((w) => ({ date: w.week, v: w.load || null }))}
              series={[{ key: 'v', label: 'Нагрузка', kind: 'bar', color: DOMAIN.training, format: (v) => fmt(v) }]}
              tooltipTitle={(d) => `Неделя с ${fmtDate(d)}`}
            />
          ) : (
            <NoPeriodData />
          )}
        </ChartCard>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardTitle sub="Год тренировок · насыщенность — минуты за день">Календарь</CardTitle>
          <CalendarHeatmap
            from={addDays(to, -364)}
            to={to}
            value={(d) => data.value('workout_min', d)}
            thresholds={[30, 60, 90, 120]}
            format={(v) => `${fmtDuration(v)} тренировок`}
            legend={['меньше', 'больше']}
          />
        </Card>
        <Card>
          <CardTitle sub="Минуты за период">Виды активности</CardTitle>
          {types.length ? (
            <HBarList color={DOMAIN.training} items={types.slice(0, 8).map((t) => ({ key: t.type, label: t.label, sub: `${t.count} трен.`, value: t.minutes, display: fmtDuration(t.minutes) }))} />
          ) : (
            <NoPeriodData what="тренировок" />
          )}
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card>
          <CardTitle sub={`Рабочие подходы в неделю${range.days < 28 ? ' (за 4 недели)' : ''}; вспомогательные мышцы — ½ подхода`}>Мышечные группы</CardTitle>
          {muscles.length ? (
            <HBarList
              color={DOMAIN.training}
              bandLabel="10–20 подходов в неделю — диапазон для роста"
              items={muscles.map((m) => ({ key: m.group, label: m.label, value: m.setsPerWeek, display: fmt(m.setsPerWeek, 1), band: [10, 20] as [number, number] }))}
            />
          ) : (
            <NoPeriodData what="силовых" />
          )}
        </Card>
        <Card className="lg:col-span-2">
          <CardTitle sub="Лучшие подходы относительно всей истории">Рекорды за период</CardTitle>
          {prs.length ? (
            <ul className="divide-y divide-line">
              {prs.slice(0, 8).map((p) => (
                <li key={`${p.date}-${p.exercise}-${p.kind}`} className="flex items-center gap-3 py-2.5 text-sm">
                  <Trophy className="size-4 shrink-0 text-warning-ink" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <Link to={`/training/exercise/${encodeURIComponent(p.exercise)}`} className="font-medium text-ink hover:underline">
                      {p.exercise}
                    </Link>
                    <div className="text-xs text-muted">
                      {fmtDate(p.date, 'weekday')} · {p.kind === 'e1rm' ? `оценочный 1ПМ ${fmt(p.value, 1)} кг (было ${fmt(p.previous, 1)})` : `новый максимальный вес (было ${fmt(p.previous, 1)} кг)`}
                    </div>
                  </div>
                  <span className="tabular font-semibold text-ink">
                    {fmt(p.weight, 1)} кг × {fmt(p.reps)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="py-6 text-center text-sm text-muted">За период рекордов нет — посмотрите на плато в таблице упражнений ниже.</p>
          )}
        </Card>
      </div>

      <ExerciseTable data={data} exercises={exercises} to={to} />

      <Card>
        <CardTitle sub="Нажмите, чтобы увидеть подходы">Тренировки за период</CardTitle>
        <WorkoutList data={data} workouts={[...workouts].reverse().slice(0, 30)} />
      </Card>
    </div>
  );
}

function ProgressGrid({ data, from, to }: { data: HealthData; from: string; to: string }) {
  const items = useMemo(() => progressHighlights(data, from, to, 6), [data, from, to]);
  if (!items.length) return null;
  const weeks = Math.round((dayNum(to) - dayNum(from) + 1) / 7);
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-ink">Прогресс в упражнениях</h2>
          <p className="text-[13px] text-muted">
            Самые частые упражнения: оценочный 1ПМ и тренд за {weeks} {plural(weeks, 'неделю', 'недели', 'недель')}
          </p>
        </div>
        <a href="#exercises" className="text-[13px] text-accent-ink hover:underline">
          Все упражнения ↓
        </a>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {items.map((item) => (
          <ProgressCard key={item.summary.name} item={item} from={from} to={to} />
        ))}
      </div>
    </section>
  );
}

type SortKey = 'sessions' | 'trend' | 'best' | 'last';

function ExerciseTable({ data, exercises, to }: { data: HealthData; exercises: ReturnType<typeof exerciseSummaries>; to: string }) {
  const [sort, setSort] = useState<SortKey>('sessions');
  // e1RM trend over the last 12 weeks for each exercise
  const sparks = useMemo(() => {
    const sessions = sessionsByExercise(data);
    const since = addDays(to, -83);
    return new Map(exercises.map((e) => [e.name, exerciseProgress(sessions.get(e.name) ?? []).filter((p) => p.date >= since && p.date <= to).map((p) => p.trend)]));
  }, [data, exercises, to]);
  const sorted = [...exercises].sort((a, b) => {
    if (sort === 'trend') return (b.trendPct ?? -999) - (a.trendPct ?? -999);
    if (sort === 'best') return (b.bestE1rm ?? 0) - (a.bestE1rm ?? 0);
    if (sort === 'last') return b.lastDate.localeCompare(a.lastDate);
    return b.sessions - a.sessions;
  });
  return (
    <Card id="exercises" className="scroll-mt-20">
      <CardTitle
        sub="1ПМ — оценка максимума на 1 повтор по формуле Эпли; тренд — изменение за 12 недель"
        right={
          <Segmented<SortKey>
            size="sm"
            value={sort}
            onChange={setSort}
            ariaLabel="Сортировка"
            options={[
              { value: 'sessions', label: 'Частые' },
              { value: 'trend', label: 'Прогресс' },
              { value: 'best', label: '1ПМ' },
              { value: 'last', label: 'Недавние' },
            ]}
          />
        }
      >
        Упражнения
      </CardTitle>
      {sorted.length ? (
        <DataTable
          maxHeight={520}
          columns={[
            {
              key: 'name',
              label: 'Упражнение',
              render: (e) => (
                <Link to={`/training/exercise/${encodeURIComponent(e.name)}`} className="font-medium hover:underline">
                  {e.name}
                </Link>
              ),
            },
            { key: 'muscle', label: 'Группа', render: (e) => <span className="text-ink-2">{MUSCLE_LABELS[e.muscle]}</span> },
            { key: 'sessions', label: 'Трен.', align: 'right', render: (e) => e.sessions },
            { key: 'best', label: 'Лучший 1ПМ', align: 'right', render: (e) => (e.bestE1rm ? `${fmt(e.bestE1rm, 1)} кг` : '—') },
            { key: 'spark', label: '12 недель', render: (e) => <Sparkline values={sparks.get(e.name) ?? []} color="var(--s-blue)" /> },
            { key: 'trend', label: 'Тренд/мес', align: 'right', render: (e) => (e.trendPct === null ? '—' : `${fmtSigned(e.trendPct, 1)} %`) },
            {
              key: 'state',
              label: '',
              render: (e) =>
                e.plateau ? <StatusBadge tone="warning">плато</StatusBadge> : e.trendPct !== null && e.trendPct >= 1 ? <StatusBadge tone="good">растёт</StatusBadge> : null,
            },
            { key: 'last', label: 'Последний раз', align: 'right', render: (e) => fmtDate(e.lastDate) },
          ]}
          rows={sorted}
        />
      ) : (
        <NoPeriodData what="силовых упражнений" />
      )}
    </Card>
  );
}
