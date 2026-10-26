import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FlaskConical, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { addDays, dateRange } from '@shared/time.ts';
import { PageHeader } from '../app/AppLayout.tsx';
import { useExperiments } from '../app/hooks.ts';
import { useStore } from '../app/session.tsx';
import { WithData, type PageCtx } from '../app/WithData.tsx';
import { Button, Card, CardTitle, EmptyState, Input, Label, Meter, Segmented, StatusBadge, type Tone } from '../components/ui/primitives.tsx';
import {
  analyzeExperiment,
  EXPERIMENT_METRICS,
  EXPERIMENT_TEMPLATES,
  experimentState,
  formatDiff,
  lagOf,
  MIN_DAYS,
  summarize,
  type ExperimentAnalysis,
  type ExperimentTemplate,
  type MetricComparison,
  type Verdict,
} from '../lib/analytics/experiments.ts';
import type { HealthData } from '../lib/data/dataset.ts';
import { metricMeta } from '../lib/data/dataset.ts';
import type { Experiment, ExperimentDraft } from '../lib/data/types.ts';
import { fmt, fmtClockHours, fmtDate, fmtDuration } from '../lib/format.ts';
import { cn } from '../lib/utils.ts';

export default function ExperimentsPage() {
  return (
    <>
      <PageHeader
        title="Эксперименты"
        sub="Проверьте на себе, что улучшает сон и восстановление: держите правило 2–3 недели и сравните с тем, что было до"
        period={false}
      />
      <WithData allowEmpty>{(ctx) => <Experiments {...ctx} />}</WithData>
    </>
  );
}

const DURATIONS = ['7', '14', '21', '28'] as const;

const VERDICT: Record<Verdict, { tone: Tone; label: string }> = {
  better: { tone: 'good', label: 'Лучше' },
  worse: { tone: 'serious', label: 'Хуже' },
  changed: { tone: 'info', label: 'Изменилось' },
  none: { tone: 'neutral', label: 'Без разницы' },
  insufficient: { tone: 'neutral', label: 'Мало данных' },
};

function fmtValue(metric: string, v: number | null): string {
  if (v === null) return '—';
  const meta = metricMeta(metric);
  if (meta.format === 'hours') return fmtDuration(v * 60);
  if (meta.format === 'clock') return fmtClockHours(v);
  return `${fmt(v, meta.decimals)}${meta.unitLabel ? ` ${meta.unitLabel}` : ''}`;
}

const span = (from: string, to: string) => `${fmtDate(from)} – ${fmtDate(to)}`;

function useSaveExperiment() {
  const store = useStore();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (e: ExperimentDraft) => store.saveExperiment(e),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['experiments'] }),
  });
}

function Experiments({ data }: PageCtx) {
  const q = useExperiments();
  const [draftFrom, setDraftFrom] = useState<ExperimentTemplate | 'custom' | null>(null);
  const order = { running: 0, planned: 1, done: 2 } as const;
  const list = [...(q.data ?? [])].sort(
    (a, b) => order[experimentState(a, data.today)] - order[experimentState(b, data.today)] || b.start_date.localeCompare(a.start_date),
  );

  return (
    <div className="space-y-5">
      {draftFrom ? (
        <NewExperiment data={data} from={draftFrom} onClose={() => setDraftFrom(null)} />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={() => setDraftFrom('custom')}>
            <Plus className="size-4" /> Новый эксперимент
          </Button>
        </div>
      )}

      {q.isLoading ? null : list.length ? (
        <div className="space-y-4">
          {list.map((e) => (
            <ExperimentCard key={e.id} data={data} e={e} />
          ))}
        </div>
      ) : (
        !draftFrom && (
          <Card>
            <EmptyState
              icon={<FlaskConical className="size-10" />}
              title="Экспериментов пока нет"
              text="Выберите правило и держите его 2–3 недели. HealthTrack сравнит сон, HRV и пульс с таким же периодом до начала и покажет, есть ли разница."
            />
            <div className="flex flex-wrap justify-center gap-2 pb-4">
              {EXPERIMENT_TEMPLATES.map((t) => (
                <button key={t.key} onClick={() => setDraftFrom(t)} className="rounded-full border border-line px-3 py-1.5 text-[13px] text-ink-2 hover:bg-surface-2">
                  {t.title}
                </button>
              ))}
            </div>
          </Card>
        )
      )}

      <Card>
        <CardTitle>Как это работает</CardTitle>
        <ul className="list-disc space-y-1.5 pl-5 text-[13px] leading-relaxed text-ink-2 marker:text-muted">
          <li>Период правила сравнивается с таким же числом дней прямо перед началом.</li>
          <li>Сон, HRV и пульс покоя отвечают за вечер накануне: день с правилом сравнивается со следующей ночью.</li>
          <li>Дни, когда правило нарушено, отметьте — они не попадут в сравнение.</li>
          <li>
            «Лучше» или «хуже» — когда 95 % доверительный интервал разницы не включает ноль и эффект не крошечный. Дни внутри периода зависят друг от друга, поэтому
            это ориентир, а не доказательство: для уверенности повторите эксперимент.
          </li>
        </ul>
      </Card>
    </div>
  );
}

function NewExperiment({ data, from, onClose }: { data: HealthData; from: ExperimentTemplate | 'custom'; onClose: () => void }) {
  const save = useSaveExperiment();
  const [template, setTemplate] = useState<ExperimentTemplate | null>(from === 'custom' ? null : from);
  const [title, setTitle] = useState(template?.title ?? '');
  const [hypothesis, setHypothesis] = useState(template?.hypothesis ?? '');
  const [start, setStart] = useState(data.today);
  const [days, setDays] = useState<(typeof DURATIONS)[number]>(String(template?.days ?? 14) as (typeof DURATIONS)[number]);
  const [metrics, setMetrics] = useState<string[]>(template?.metrics ?? ['sleep_hours', 'hrv', 'resting_hr']);

  const choose = (t: ExperimentTemplate | null) => {
    setTemplate(t);
    setTitle(t?.title ?? '');
    setHypothesis(t?.hypothesis ?? '');
    if (t) {
      setDays(String(t.days) as (typeof DURATIONS)[number]);
      setMetrics(t.metrics);
    }
  };
  const toggle = (m: string) => setMetrics((xs) => (xs.includes(m) ? xs.filter((x) => x !== m) : [...xs, m]));
  const offered = EXPERIMENT_METRICS.filter((m) => data.has(m) || metrics.includes(m));
  const length = Number(days);
  const baseline = { from: addDays(start, -length), to: addDays(start, -1) };
  const thin = metrics.filter((m) => {
    const lag = lagOf(m);
    return dateRange(baseline.from, baseline.to).filter((d) => data.value(m, addDays(d, lag)) !== null).length < MIN_DAYS;
  });
  const valid = title.trim() && metrics.length && /^\d{4}-\d{2}-\d{2}$/.test(start);

  async function submit() {
    if (!valid) return;
    await save.mutateAsync({
      title: title.trim(),
      hypothesis: hypothesis.trim() || null,
      template: template?.key ?? null,
      start_date: start,
      end_date: addDays(start, length - 1),
      metrics,
      skip_dates: [],
      status: 'active',
    });
    onClose();
  }

  return (
    <Card>
      <CardTitle sub="Выберите готовое правило или придумайте своё">Новый эксперимент</CardTitle>
      <div className="mb-4 flex flex-wrap gap-1.5">
        {EXPERIMENT_TEMPLATES.map((t) => (
          <button
            key={t.key}
            onClick={() => choose(t)}
            aria-pressed={template?.key === t.key}
            className={cn(
              'rounded-full border px-3 py-1 text-xs',
              template?.key === t.key ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line text-ink-2 hover:bg-surface-2',
            )}
          >
            {t.title}
          </button>
        ))}
        <button
          onClick={() => choose(null)}
          aria-pressed={!template}
          className={cn('rounded-full border px-3 py-1 text-xs', !template ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line text-ink-2 hover:bg-surface-2')}
        >
          Своё правило
        </button>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor="exp-title">Правило</Label>
          <Input id="exp-title" value={title} maxLength={120} placeholder="Например: без сладкого после ужина" onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="exp-hypothesis" hint="необязательно">
            Что ожидаете
          </Label>
          <Input id="exp-hypothesis" value={hypothesis} maxLength={500} placeholder="Например: глубокого сна станет больше" onChange={(e) => setHypothesis(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="exp-start">Начало</Label>
          <Input id="exp-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        </div>
        <div>
          <Label>Длительность</Label>
          <Segmented<(typeof DURATIONS)[number]> ariaLabel="Длительность" value={days} onChange={setDays} options={DURATIONS.map((d) => ({ value: d, label: `${d} дн.` }))} />
        </div>
      </div>
      <div className="mt-4">
        <Label>Что сравнивать</Label>
        <div className="flex flex-wrap gap-1.5">
          {offered.map((m) => (
            <button
              key={m}
              onClick={() => toggle(m)}
              aria-pressed={metrics.includes(m)}
              className={cn(
                'rounded-full border px-3 py-1 text-xs',
                metrics.includes(m) ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line text-ink-2 hover:bg-surface-2',
              )}
            >
              {metricMeta(m).label}
            </button>
          ))}
        </div>
      </div>
      <p className="mt-4 rounded-xl bg-surface-2 px-3 py-2 text-[13px] text-ink-2">
        {span(start, addDays(start, length - 1))} — правило; сравнение с периодом {span(baseline.from, baseline.to)}.
        {thin.length > 0 && ` До начала мало данных: ${thin.map((m) => metricMeta(m).label.toLowerCase()).join(', ')} — по ним вывода может не быть.`}
      </p>
      {save.error && <p className="mt-2 text-sm text-critical-ink">{(save.error as Error).message}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="primary" onClick={submit} disabled={!valid} loading={save.isPending}>
          Начать эксперимент
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Отмена
        </Button>
      </div>
    </Card>
  );
}

function ExperimentCard({ data, e }: { data: HealthData; e: Experiment }) {
  const a = useMemo(() => analyzeExperiment(data, e), [data, e]);
  const save = useSaveExperiment();
  const store = useStore();
  const qc = useQueryClient();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const remove = useMutation({
    mutationFn: () => store.deleteExperiment(e.id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['experiments'] }),
  });
  const brokenToday = e.skip_dates.includes(data.today);
  const status =
    a.state === 'planned'
      ? { tone: 'info' as Tone, label: `Начнётся ${fmtDate(e.start_date)}` }
      : a.state === 'running'
        ? { tone: 'info' as Tone, label: `Идёт · день ${a.day} из ${a.length}` }
        : { tone: 'good' as Tone, label: 'Завершён' };
  const enough = a.results.some((r) => r.verdict !== 'insufficient');

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold leading-tight text-ink">{e.title}</h3>
          <p className="mt-0.5 text-xs text-muted">
            {span(e.start_date, e.end_date)} · сравнение с {span(a.baseline.from, a.baseline.to)}
            {a.skipped ? ` · без ${a.skipped} ${a.skipped === 1 ? 'дня' : 'дней'} с нарушением` : ''}
          </p>
        </div>
        <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
      </div>
      {a.state === 'running' && <Meter value={a.day} max={a.length} className="mt-3" label="Прогресс эксперимента" />}
      {e.hypothesis && <p className="mt-2 text-[13px] text-ink-2">Гипотеза: {e.hypothesis}</p>}
      {a.state !== 'planned' && enough && (
        <p className="mt-3 rounded-xl bg-surface-2 px-3 py-2 text-[13px] leading-relaxed text-ink">
          <span className="font-medium">{a.state === 'done' ? 'Итог: ' : 'Пока: '}</span>
          {summarize(a)}
        </p>
      )}
      {a.state !== 'planned' && (
        <ul className="mt-3 divide-y divide-line">
          {a.results.map((r) => (
            <ResultRow key={r.metric} data={data} a={a} r={r} skip={e.skip_dates} />
          ))}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {a.state === 'running' && (
          <Button
            size="sm"
            variant={brokenToday ? 'primary' : 'secondary'}
            aria-pressed={brokenToday}
            loading={save.isPending}
            onClick={() =>
              save.mutate({ ...e, skip_dates: brokenToday ? e.skip_dates.filter((d) => d !== data.today) : [...e.skip_dates, data.today] })
            }
          >
            {brokenToday ? 'Сегодня нарушено ✓' : 'Сегодня нарушил правило'}
          </Button>
        )}
        {a.state === 'running' && (
          <Button size="sm" variant="ghost" onClick={() => save.mutate({ ...e, status: 'finished', end_date: data.today })}>
            Завершить сейчас
          </Button>
        )}
        {confirmDelete ? (
          <Button size="sm" variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
            Точно удалить?
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>
            Удалить
          </Button>
        )}
      </div>
    </Card>
  );
}

function ResultRow({ data, a, r, skip }: { data: HealthData; a: ExperimentAnalysis; r: MetricComparison; skip: string[] }) {
  const v = VERDICT[r.verdict];
  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[13px] font-medium text-ink">{metricMeta(r.metric).label}</span>
        <StatusBadge tone={v.tone}>{v.label}</StatusBadge>
      </div>
      <p className="mt-1 text-[13px] text-ink-2">
        {!r.before.n && !r.during.n ? (
          <span className="text-muted">Нет данных за эти дни — показатель не записывается.</span>
        ) : (
          <>
            до {fmtValue(r.metric, r.before.mean)} → {fmtValue(r.metric, r.during.mean)}
          </>
        )}
        {r.diff !== null && r.verdict !== 'insufficient' && (
          <>
            {' '}
            · <span className="text-ink">{formatDiff(r.metric, r.diff)}</span>
            {r.ci && (
              <span className="text-muted">
                {' '}
                (95 % ДИ {formatDiff(r.metric, r.ci[0])} … {formatDiff(r.metric, r.ci[1])}, p {r.p !== null && r.p < 0.001 ? '< 0,001' : `= ${fmt(r.p, 3)}`})
              </span>
            )}
          </>
        )}
        {r.verdict === 'insufficient' && (r.before.n > 0 || r.during.n > 0) && <span className="text-muted"> · нужно хотя бы {MIN_DAYS} дня с данными в каждом периоде (сейчас {r.before.n} и {r.during.n})</span>}
      </p>
      <PhaseChart data={data} a={a} r={r} skip={skip} />
    </li>
  );
}

/** Daily values over both periods: the rule period shaded, each period's mean dashed. */
function PhaseChart({ data, a, r, skip }: { data: HealthData; a: ExperimentAnalysis; r: MetricComparison; skip: string[] }) {
  const lag = lagOf(r.metric);
  const days = dateRange(a.baseline.from, a.rule.to);
  const skipped = new Set(skip);
  const points = days.map((d, i) => ({ i, d, v: skipped.has(d) ? null : data.value(r.metric, addDays(d, lag)) }));
  const values = points.flatMap((p) => (p.v === null ? [] : [p.v]));
  if (values.length < 2) return null;
  const W = 300;
  const H = 56;
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (hi - lo < 1e-9) [lo, hi] = [lo - 1, hi + 1];
  const pad = (hi - lo) * 0.12;
  const x = (i: number) => (days.length === 1 ? W / 2 : (i / (days.length - 1)) * W);
  const y = (v: number) => H - ((v - (lo - pad)) / (hi - lo + 2 * pad)) * H;
  const ruleStart = days.indexOf(a.rule.from);
  const segments: string[] = [];
  let current: string[] = [];
  for (const p of points) {
    if (p.v === null) {
      if (current.length) segments.push(current.join(' '));
      current = [];
    } else current.push(`${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`);
  }
  if (current.length) segments.push(current.join(' '));
  const mean = (m: number | null, from: number, to: number, color: string) =>
    m === null ? null : <line x1={x(from)} x2={x(to)} y1={y(m)} y2={y(m)} style={{ stroke: color }} strokeWidth={1.5} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="mt-2 h-14 w-full" role="img" aria-label={`${metricMeta(r.metric).label}: до и во время эксперимента`}>
      {ruleStart >= 0 && <rect x={x(ruleStart)} y={0} width={W - x(ruleStart)} height={H} style={{ fill: 'var(--accent-soft)' }} opacity={0.5} />}
      {segments.map((s, i) =>
        s.includes(' ') ? (
          <polyline key={i} points={s} fill="none" style={{ stroke: 'var(--ink-2)' }} strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        ) : null,
      )}
      {mean(r.before.mean, 0, Math.max(0, ruleStart - 1), 'var(--muted)')}
      {ruleStart >= 0 && mean(r.during.mean, ruleStart, days.length - 1, 'var(--accent)')}
      {points.map((p) =>
        p.v === null ? null : (
          <rect key={p.d} x={x(p.i) - W / days.length / 2} y={0} width={W / days.length} height={H} fill="transparent">
            <title>{`${fmtDate(p.d)}: ${fmtValue(r.metric, p.v)}`}</title>
          </rect>
        ),
      )}
    </svg>
  );
}
