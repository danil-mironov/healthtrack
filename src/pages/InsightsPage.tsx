import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { PageHeader } from '../app/AppLayout.tsx';
import { useInsights } from '../app/hooks.ts';
import { useSession, useStore } from '../app/session.tsx';
import { WithData, type PageCtx } from '../app/WithData.tsx';
import { ScatterPlot } from '../components/charts/ScatterPlot.tsx';
import { InsightCard } from '../components/domain/InsightCard.tsx';
import { Markdown } from '../components/ui/Markdown.tsx';
import { Button, Card, CardTitle, Label, Segmented, Select, StatusBadge } from '../components/ui/primitives.tsx';
import { correlationStrength, discoverCorrelations, pairSeries } from '../lib/analytics/correlations.ts';
import { allMetricMeta, metricMeta } from '../lib/data/dataset.ts';
import { CATEGORY_LABELS, type InsightCategory } from '../lib/insights/engine.ts';
import { buildCoachSummary } from '../lib/insights/summary.ts';
import { fmt, fmtClockHours, fmtDate, fmtDateTime } from '../lib/format.ts';

export default function InsightsPage() {
  return (
    <>
      <PageHeader title="Инсайты" sub="Рекомендации, закономерности в ваших данных и ИИ-разбор недели" />
      <WithData>{(ctx) => <Insights {...ctx} />}</WithData>
    </>
  );
}

function Insights(ctx: PageCtx) {
  const { data } = ctx;
  const insights = useInsights(data);
  const [cat, setCat] = useState<InsightCategory | 'all'>('all');
  const cats = [...new Set(insights.map((i) => i.category))];
  const shown = cat === 'all' ? insights : insights.filter((i) => i.category === cat);
  return (
    <div className="space-y-8">
      <section>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className="mr-2 text-lg font-semibold">Рекомендации</h2>
          <div className="flex flex-wrap gap-1.5">
            {(['all', ...cats] as const).map((c) => (
              <button
                key={c}
                onClick={() => setCat(c)}
                aria-pressed={cat === c}
                className={
                  cat === c
                    ? 'rounded-full border border-accent bg-accent-soft px-3 py-1 text-xs text-accent-ink'
                    : 'rounded-full border border-line px-3 py-1 text-xs text-ink-2 hover:bg-surface-2'
                }
              >
                {c === 'all' ? `Все · ${insights.length}` : CATEGORY_LABELS[c]}
              </button>
            ))}
          </div>
        </div>
        {shown.length ? (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {shown.map((i) => (
              <InsightCard key={i.id} insight={i} />
            ))}
          </div>
        ) : (
          <Card>
            <p className="text-sm text-muted">Пока нечего посоветовать — нужно больше данных.</p>
          </Card>
        )}
        <p className="mt-3 text-xs text-muted">
          Рекомендации строятся по вашим собственным данным и общепринятым нормам (ВОЗ, ACSM) и не заменяют консультацию врача.
        </p>
      </section>

      <CorrelationExplorer {...ctx} />
      <AiCoach {...ctx} insights={insights} />
    </div>
  );
}

const LAG_LABELS: Record<string, string> = { '0': 'тот же день', '1': 'на следующий день', '2': 'через 2 дня' };

function CorrelationExplorer({ data, range }: PageCtx) {
  const [params, setParams] = useSearchParams();
  const available = useMemo(() => allMetricMeta().filter((m) => data.has(m.key)).sort((a, b) => a.label.localeCompare(b.label, 'ru')), [data]);
  const x = params.get('x') ?? (data.has('steps') ? 'steps' : (available[0]?.key ?? ''));
  const y = params.get('y') ?? (data.has('sleep_hours') ? 'sleep_hours' : (available[1]?.key ?? ''));
  const lag = Number(params.get('lag') ?? 1);
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    p.set(k, v);
    setParams(p, { replace: true });
  };
  const res = x && y ? pairSeries(data, x, y, lag, range.from, range.to) : null;
  const discovered = useMemo(() => discoverCorrelations(data, range.from, range.to, 0.2, 15).slice(0, 8), [data, range.from, range.to]);
  const fmtFor = (key: string) => {
    const m = metricMeta(key);
    return (v: number) => (m.format === 'clock' ? fmtClockHours(v) : `${fmt(v, m.decimals)}${m.unitLabel ? ` ${m.unitLabel}` : ''}`);
  };

  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">Закономерности</h2>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardTitle sub="Выберите два показателя — график покажет, связаны ли они в ваших данных">Исследовать связь</CardTitle>
          <div className="mb-4 grid gap-3 sm:grid-cols-3">
            <div>
              <Label htmlFor="cx">Показатель (день D)</Label>
              <Select id="cx" value={x} onChange={(e) => set('x', e.target.value)}>
                {available.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="cy">Влияет на</Label>
              <Select id="cy" value={y} onChange={(e) => set('y', e.target.value)}>
                {available.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label>Когда</Label>
              <Segmented
                size="sm"
                value={String(lag)}
                onChange={(v) => set('lag', v)}
                options={[
                  { value: '0', label: 'D' },
                  { value: '1', label: 'D+1' },
                  { value: '2', label: 'D+2' },
                ]}
                ariaLabel="Сдвиг"
              />
            </div>
          </div>
          {res && res.points.length >= 5 ? (
            <>
              <ScatterPlot
                points={res.points}
                slope={res.slope}
                intercept={res.intercept}
                xLabel={metricMeta(x).label}
                yLabel={metricMeta(y).label}
                xFormat={fmtFor(x)}
                yFormat={fmtFor(y)}
              />
              {res.corr && (
                <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                  <StatusBadge tone={Math.abs(res.corr.r) >= 0.3 && res.corr.p < 0.05 ? 'info' : 'neutral'}>
                    {Math.abs(res.corr.r) < 0.2 ? 'Связи нет' : `${correlationStrength(res.corr.r)} ${res.corr.r > 0 ? 'положительная' : 'отрицательная'} связь`}
                  </StatusBadge>
                  <span className="text-ink-2">
                    r = {fmt(res.corr.r, 2)}, {res.corr.n} дней, {res.corr.p < 0.05 ? 'статистически значимо (p < 0,05)' : 'может быть случайностью'} · {LAG_LABELS[String(lag)]}
                  </span>
                </div>
              )}
            </>
          ) : (
            <p className="py-10 text-center text-sm text-muted">Слишком мало дней, где есть оба показателя. Попробуйте другой период или показатели.</p>
          )}
        </Card>
        <Card>
          <CardTitle sub="Самые сильные связи за выбранный период">Найдено автоматически</CardTitle>
          {discovered.length ? (
            <ul className="space-y-2">
              {discovered.map((d) => (
                <li key={`${d.x}-${d.y}-${d.lag}`}>
                  <button
                    onClick={() => {
                      const p = new URLSearchParams(params);
                      p.set('x', d.x);
                      p.set('y', d.y);
                      p.set('lag', String(d.lag));
                      setParams(p, { replace: true });
                    }}
                    className="w-full rounded-xl border border-line px-3 py-2 text-left text-[13px] hover:bg-surface-2"
                  >
                    <div className="text-ink">{d.text}</div>
                    <div className="text-xs text-muted">
                      r = {fmt(d.r, 2)} · {d.n} дней
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">Явных связей не найдено. Чем больше данных (и отметок в дневнике), тем больше закономерностей найдётся.</p>
          )}
        </Card>
      </div>
    </section>
  );
}

function AiCoach({ data, insights }: PageCtx & { insights: ReturnType<typeof useInsights> }) {
  const { mode } = useSession();
  const store = useStore();
  const qc = useQueryClient();
  const reports = useQuery({ queryKey: ['ai-reports', mode], queryFn: () => store.listReports(), enabled: mode === 'supabase' });
  const generate = useMutation({
    mutationFn: () => store.generateReport(buildCoachSummary(data, insights)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ai-reports'] }),
  });
  const latest = reports.data?.[0];
  return (
    <section>
      <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold">
        <Bot className="size-5 text-accent-ink" /> ИИ-разбор недели
      </h2>
      <Card>
        {mode !== 'supabase' ? (
          <p className="text-sm text-muted">ИИ-разбор работает через Supabase Edge Function с ключом Anthropic — войдите в аккаунт, чтобы им воспользоваться.</p>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="max-w-2xl text-sm text-ink-2">
                Claude получает только агрегированные показатели (средние за неделю и месяц, тренды, найденные закономерности) и пишет персональный разбор с приоритетами на следующую неделю.
              </p>
              <Button variant="primary" onClick={() => generate.mutate()} loading={generate.isPending}>
                <Sparkles className="size-4" />
                Сделать разбор
              </Button>
            </div>
            {generate.error && <p className="text-sm text-critical-ink">{(generate.error as Error).message}</p>}
            {latest ? (
              <div className="rounded-2xl border border-line p-4 sm:p-5">
                <div className="mb-3 text-xs text-muted">
                  {fmtDateTime(latest.created_at)} · {fmtDate(latest.period_start)} — {fmtDate(latest.period_end)} · {latest.model}
                </div>
                <Markdown text={latest.content} />
              </div>
            ) : reports.isLoading ? null : (
              <p className="text-sm text-muted">Разборов пока не было.</p>
            )}
            {reports.data && reports.data.length > 1 && (
              <details className="text-sm">
                <summary className="cursor-pointer text-ink-2">Предыдущие разборы ({reports.data.length - 1})</summary>
                <div className="mt-3 space-y-4">
                  {reports.data.slice(1).map((r) => (
                    <div key={r.id} className="rounded-2xl border border-line p-4">
                      <div className="mb-2 text-xs text-muted">{fmtDateTime(r.created_at)}</div>
                      <Markdown text={r.content} />
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        )}
      </Card>
    </section>
  );
}
