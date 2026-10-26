import { ArrowRight } from 'lucide-react';
import { useMemo } from 'react';
import { Link } from 'react-router';
import { addDays, dateRange } from '@shared/time.ts';
import { PageHeader } from '../app/AppLayout.tsx';
import { useInsights } from '../app/hooks.ts';
import { WithData, type PageCtx } from '../app/WithData.tsx';
import { Rings } from '../components/charts/Rings.tsx';
import { DOMAIN, RING_COLORS } from '../components/charts/palette.ts';
import { InsightCard } from '../components/domain/InsightCard.tsx';
import { JournalCheckin } from '../components/domain/JournalCheckin.tsx';
import { SleepStagesChart, StepsChart, WeightChart } from '../components/domain/charts.tsx';
import { NORM_TONE } from '../components/domain/NormCard.tsx';
import { WorkoutList } from '../components/domain/WorkoutList.tsx';
import { Card, CardTitle, Meter, StatusBadge, ToneIcon } from '../components/ui/primitives.tsx';
import { StatTile } from '../components/ui/StatTile.tsx';
import { readiness, readinessHistory, readinessLabel } from '../lib/analytics/heart.ts';
import { byPriority, evaluateNorms, isDeviation } from '../lib/analytics/norms.ts';
import { lastDays } from '../lib/analytics/period.ts';
import { pctChange } from '../lib/analytics/stats.ts';
import { analyzeWeight } from '../lib/analytics/weight.ts';
import { fmt, fmtDate, fmtDuration, fmtRelativeDay, plural } from '../lib/format.ts';

export default function DashboardPage() {
  return (
    <>
      <PageHeader title="Обзор" period={false} />
      <WithData>{(ctx) => <Dashboard {...ctx} />}</WithData>
    </>
  );
}

function greeting(): string {
  const h = new Date().getHours();
  if (h < 5) return 'Доброй ночи';
  if (h < 12) return 'Доброе утро';
  if (h < 18) return 'Добрый день';
  return 'Добрый вечер';
}

function Dashboard({ data }: PageCtx) {
  const insights = useInsights(data);
  const today = data.today;
  const week = { from: addDays(today, -6), to: today };
  const prevWeek = { from: addDays(today, -13), to: addDays(today, -7) };
  const spark = (metric: string) => data.dense(metric, dateRange(addDays(today, -20), today));
  const delta = (metric: string, decimals = 0) => {
    const a = data.avg(metric, week.from, week.to);
    const b = data.avg(metric, prevWeek.from, prevWeek.to);
    return { a, change: a !== null && b !== null ? a - b : null, pct: pctChange(a, b), decimals };
  };
  const steps = delta('steps');
  const sleep = delta('sleep_hours', 1);
  const rhr = delta('resting_hr');
  const hrv = delta('hrv');
  const active = delta('active_energy');
  const kcal = delta('calories_in');
  const weight = analyzeWeight(data);
  const workouts7 = data.workoutsBetween(week.from, week.to).length;
  const workoutsPrev = data.workoutsBetween(prevWeek.from, prevWeek.to).length;

  return (
    <div className="space-y-5">
      <p className="-mt-3 text-sm text-muted">
        {greeting()}
        {data.profile.display_name ? `, ${data.profile.display_name}` : ''}! Последние данные: {data.lastDate ? fmtRelativeDay(data.lastDate, today) : '—'}.
      </p>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <ReadinessCard data={data} />
        <TodayCard data={data} />
        <Card className="flex flex-col">
          <CardTitle
            right={
              <Link to="/insights" className="inline-flex items-center gap-1 text-[13px] text-accent-ink hover:underline">
                Все <ArrowRight className="size-3.5" />
              </Link>
            }
          >
            Главное сейчас
          </CardTitle>
          <div className="-mx-1 flex-1 space-y-2 overflow-hidden">
            {insights.length ? (
              insights.slice(0, 3).map((i) => <InsightCard key={i.id} insight={i} compact />)
            ) : (
              <p className="py-6 text-center text-sm text-muted">Рекомендации появятся, когда накопится хотя бы неделя данных.</p>
            )}
          </div>
        </Card>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatTile
          label="Шаги в день"
          value={fmt(steps.a)}
          delta={{ value: steps.pct === null ? null : steps.pct * 100, suffix: ' %', better: 'up', vs: 'к прошлой нед.' }}
          spark={spark('steps')}
          sparkColor={DOMAIN.activity}
        />
        <StatTile
          label="Сон за ночь"
          value={sleep.a === null ? '—' : fmtDuration(sleep.a * 60)}
          delta={{ value: sleep.change === null ? null : sleep.change * 60, suffix: ' мин', better: 'up', vs: 'к прошлой нед.' }}
          spark={spark('sleep_hours')}
          sparkColor={DOMAIN.sleep}
        />
        <StatTile
          label="Пульс в покое"
          value={fmt(rhr.a)}
          unit="уд/мин"
          delta={{ value: rhr.change, better: 'down', vs: 'к прошлой нед.' }}
          spark={spark('resting_hr')}
          sparkColor={DOMAIN.heart}
        />
        <StatTile
          label="Вариабельность (HRV)"
          value={fmt(hrv.a)}
          unit="мс"
          delta={{ value: hrv.change, better: 'up', vs: 'к прошлой нед.' }}
          spark={spark('hrv')}
          sparkColor={DOMAIN.heart}
        />
        <StatTile
          label="Вес (тренд)"
          value={fmt(weight.current, 1)}
          unit="кг"
          delta={{
            value: weight.weeklyRate,
            decimals: 2,
            suffix: ' кг',
            vs: 'в неделю',
            better: weight.goal && weight.current ? (weight.goal < weight.current ? 'down' : 'up') : undefined,
          }}
          spark={data.dense('weight', dateRange(addDays(today, -29), today))}
          sparkColor={DOMAIN.body}
        />
        <StatTile
          label="Активные калории"
          value={fmt(active.a)}
          unit="ккал"
          delta={{ value: active.pct === null ? null : active.pct * 100, suffix: ' %', better: 'up', vs: 'к прошлой нед.' }}
          spark={spark('active_energy')}
          sparkColor={DOMAIN.activity}
        />
        <StatTile
          label="Калории рациона"
          value={fmt(kcal.a)}
          unit="ккал"
          delta={{ value: kcal.change, vs: 'к прошлой нед.' }}
          spark={spark('calories_in')}
          sparkColor={DOMAIN.nutrition}
        />
        <StatTile label="Тренировок за 7 дней" value={workouts7} delta={{ value: workouts7 - workoutsPrev, better: 'up', vs: 'к прошлой нед.' }} foot={`цель — ${data.profile.goal_workouts_per_week} в неделю`} />
      </div>

      <NormsCard data={data} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <StepsChart data={data} from={addDays(today, -29)} to={today} title="Шаги за 30 дней" />
        <SleepStagesChart data={data} from={addDays(today, -13)} to={today} title="Сон за 2 недели" />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <WeightChart data={data} from={addDays(today, -89)} to={today} title="Вес за 3 месяца" />
        <Card>
          <CardTitle
            right={
              <Link to="/training" className="inline-flex items-center gap-1 text-[13px] text-accent-ink hover:underline">
                Все <ArrowRight className="size-3.5" />
              </Link>
            }
          >
            Последние тренировки
          </CardTitle>
          <WorkoutList data={data} workouts={[...data.workouts].reverse().slice(0, 5)} />
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <JournalCheckin data={data} />
      </div>
    </div>
  );
}

function ReadinessCard({ data }: { data: PageCtx['data'] }) {
  const r = readiness(data, data.today) ?? readiness(data, addDays(data.today, -1));
  const history = readinessHistory(data, addDays(data.today, -13), data.today);
  if (!r) {
    return (
      <Card>
        <CardTitle>Готовность</CardTitle>
        <p className="text-sm text-muted">
          Для расчёта нужны HRV, пульс покоя и сон хотя бы за неделю (Apple Watch). Как только данные накопятся, здесь появится оценка восстановления.
        </p>
      </Card>
    );
  }
  const status = readinessLabel(r.score);
  return (
    <Card>
      <CardTitle sub={r.date === data.today ? 'Сегодня' : `На ${fmtDate(r.date, 'weekday')}`}>Готовность к нагрузке</CardTitle>
      <div className="flex items-end gap-4">
        <div className="text-[56px] font-semibold leading-none tracking-tight text-ink">{r.score}</div>
        <div className="pb-1.5">
          <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
        </div>
      </div>
      <ul className="mt-4 space-y-2.5">
        {r.components.map((c) => (
          <li key={c.key}>
            <div className="mb-1 flex items-center justify-between text-[13px]">
              <span className="text-ink-2">{c.label}</span>
              <span className="text-xs text-muted">{c.detail}</span>
            </div>
            <Meter value={c.score} max={100} color="var(--accent)" label={c.label} />
          </li>
        ))}
      </ul>
      {history.length > 3 && (
        <p className="mt-3 text-xs text-muted">
          Среднее за 2 недели: {fmt(history.reduce((a, p) => a + p.value, 0) / history.length)} · HRV и пульс сравниваются с вашей нормой за 30 дней
        </p>
      )}
    </Card>
  );
}

function NormsCard({ data }: { data: PageCtx['data'] }) {
  const report = useMemo(() => evaluateNorms(data, lastDays(data.today, 30)), [data]);
  const counted = report.results.filter((r) => !r.unreliable);
  if (!counted.length) return null;
  const off = counted.filter((r) => isDeviation(r.zone.tone)).sort(byPriority);
  return (
    <Card>
      <CardTitle
        sub={`За 30 дней в норме ${counted.length - off.length} из ${counted.length} ${plural(counted.length, 'показателя', 'показателей', 'показателей')}`}
        right={
          <Link to="/norms" className="inline-flex items-center gap-1 text-[13px] text-accent-ink hover:underline">
            Все <ArrowRight className="size-3.5" />
          </Link>
        }
      >
        Сравнение с нормой
      </CardTitle>
      {off.length ? (
        <div className="flex flex-wrap gap-2">
          {off.map((r) => (
            <Link
              key={r.key}
              to={`/norms#norm-${r.key}`}
              className="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-[13px] transition-colors hover:bg-surface-2"
            >
              <ToneIcon tone={NORM_TONE[r.zone.tone]} className="size-3.5" />
              <span className="text-ink">{r.label}</span>
              <span className="text-muted">· {r.zone.label.toLowerCase()}</span>
            </Link>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted">Все показатели, по которым есть данные, — в пределах нормы.</p>
      )}
    </Card>
  );
}

function TodayCard({ data }: { data: PageCtx['data'] }) {
  const ringDate = data.rings.has(data.today) ? data.today : addDays(data.today, -1);
  const ring = data.rings.get(ringDate);
  const night = data.sleepByDate.get(data.today);
  const steps = data.value('steps', data.today);
  return (
    <Card>
      <CardTitle sub={ring ? `${ringDate === data.today ? 'Сегодня' : 'Вчера'}${ring.estimated ? ' · по данным часов' : ''}` : undefined}>Активность</CardTitle>
      {ring && ring.move_goal ? (
        <div className="flex items-center gap-5">
          <Rings
            move={{ value: ring.move_kcal ?? 0, goal: ring.move_goal }}
            exercise={ring.exercise_goal ? { value: ring.exercise_min ?? 0, goal: ring.exercise_goal } : null}
            stand={ring.stand_goal ? { value: ring.stand_hours ?? 0, goal: ring.stand_goal } : null}
            size={116}
          />
          <ul className="space-y-2 text-sm">
            <RingLine color={RING_COLORS.move} label="Подвижность" value={`${fmt(ring.move_kcal)}/${fmt(ring.move_goal)} ккал`} />
            {ring.exercise_goal ? <RingLine color={RING_COLORS.exercise} label="Упражнения" value={`${fmt(ring.exercise_min)}/${fmt(ring.exercise_goal)} мин`} /> : null}
            {ring.stand_goal ? <RingLine color={RING_COLORS.stand} label="С разминкой" value={`${fmt(ring.stand_hours)}/${fmt(ring.stand_goal)} ч`} /> : null}
          </ul>
        </div>
      ) : (
        <p className="text-sm text-muted">Нет данных колец Apple Fitness за сегодня.</p>
      )}
      <div className="mt-4 grid grid-cols-2 gap-3 border-t border-line pt-4">
        <div>
          <div className="text-xs text-muted">Шаги сегодня</div>
          <div className="text-lg font-semibold">{fmt(steps)}</div>
          <Meter value={steps ?? 0} max={data.profile.goal_steps} color={DOMAIN.activity} className="mt-1.5" label="Шаги к цели" />
        </div>
        <div>
          <div className="text-xs text-muted">Сон прошлой ночью</div>
          <div className="text-lg font-semibold">{night ? fmtDuration(night.asleep_min) : '—'}</div>
          <Meter value={night?.asleep_min ?? 0} max={data.profile.goal_sleep_hours * 60} color={DOMAIN.sleep} className="mt-1.5" label="Сон к цели" />
        </div>
      </div>
    </Card>
  );
}

function RingLine({ color, label, value }: { color: string; label: string; value: string }) {
  return (
    <li>
      <div className="flex items-center gap-1.5 text-xs text-muted">
        <span className="inline-block size-2 rounded-full" style={{ background: color }} />
        {label}
      </div>
      <div className="tabular font-semibold text-ink">{value}</div>
    </li>
  );
}
