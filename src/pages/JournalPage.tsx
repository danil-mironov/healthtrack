import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { addDays } from '@shared/time.ts';
import { PageHeader } from '../app/AppLayout.tsx';
import { NoPeriodData, WithData, type PageCtx } from '../app/WithData.tsx';
import { ChartCard } from '../components/charts/ChartCard.tsx';
import { C } from '../components/charts/palette.ts';
import { TimeChart, legendFor, type SeriesSpec } from '../components/charts/TimeChart.tsx';
import { JournalCheckin } from '../components/domain/JournalCheckin.tsx';
import { Card, CardTitle, ToneIcon } from '../components/ui/primitives.tsx';
import { tagImpacts, tagLabel } from '../lib/analytics/journal.ts';
import { dailyRows } from '../lib/data/rows.ts';
import { fmt, fmtDate, fmtSigned } from '../lib/format.ts';

export default function JournalPage() {
  return (
    <>
      <PageHeader title="Дневник" sub="Самочувствие и отметки дня — чтобы видеть, что влияет на сон и восстановление" />
      <WithData allowEmpty>{(ctx) => <Journal {...ctx} />}</WithData>
    </>
  );
}

function Journal({ data, range }: PageCtx) {
  const [date, setDate] = useState(data.today);
  const rows = dailyRows(data, range.from, range.to, { mood: 'mood', energy: 'energy_level', stress: 'stress' });
  const series: SeriesSpec[] = [
    { key: 'mood', label: 'Настроение', kind: 'line', color: C.blue, format: (v) => `${fmt(v)}/5` },
    { key: 'energy', label: 'Энергия', kind: 'line', color: C.orange, format: (v) => `${fmt(v)}/5` },
    { key: 'stress', label: 'Стресс', kind: 'line', color: C.aqua, format: (v) => `${fmt(v)}/5` },
  ];
  const impacts = tagImpacts(data, addDays(range.to, -179), range.to);
  const entries = [...data.journal.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 20);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div>
          <div className="mb-2 flex items-center justify-between">
            <button className="rounded-lg p-1.5 text-muted hover:bg-surface-2" onClick={() => setDate(addDays(date, -1))} aria-label="Предыдущий день">
              <ChevronLeft className="size-4" />
            </button>
            <span className="text-sm font-medium text-ink-2">{date === data.today ? 'Сегодня' : fmtDate(date, 'weekday')}</span>
            <button className="rounded-lg p-1.5 text-muted hover:bg-surface-2 disabled:opacity-30" disabled={date >= data.today} onClick={() => setDate(addDays(date, 1))} aria-label="Следующий день">
              <ChevronRight className="size-4" />
            </button>
          </div>
          <JournalCheckin data={data} date={date} />
        </div>
        <Card>
          <CardTitle sub="Как отметки дня меняют показатели следующих суток (за полгода, минимум 3 отметки)">Что на вас влияет</CardTitle>
          {impacts.length ? (
            <ul className="space-y-4">
              {impacts.map((t) => (
                <li key={t.tag}>
                  <div className="mb-1.5 text-sm font-medium text-ink">
                    {t.label} <span className="font-normal text-muted">· {t.taggedDays} раз</span>
                  </div>
                  <ul className="space-y-1">
                    {t.effects.map((e) => (
                      <li key={e.metric} className="flex items-center gap-2 text-[13px]">
                        {e.better === null ? <span className="size-4" /> : <ToneIcon tone={Math.abs(e.diffPct) < 3 ? 'neutral' : e.better ? 'good' : 'warning'} />}
                        <span className="flex-1 text-ink-2">{e.label}</span>
                        <span className="tabular text-ink">
                          {fmt(e.with, 1)} vs {fmt(e.without, 1)}
                        </span>
                        <span className="w-14 text-right tabular font-medium text-ink">{fmtSigned(e.diffPct)} %</span>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">
              Отмечайте теги (алкоголь, поздний ужин, стресс…) хотя бы несколько раз — и здесь появится, как они влияют на ваш сон, HRV и пульс на следующий день.
            </p>
          )}
        </Card>
      </div>

      <ChartCard
        title="Самочувствие"
        sub="Оценки от 1 до 5"
        legend={legendFor(series)}
        table={{
          columns: [
            { key: 'date', label: 'Дата', render: (r) => fmtDate(r.date, 'weekday') },
            { key: 'mood', label: 'Настроение', align: 'right', render: (r) => fmt(r.mood as number | null) },
            { key: 'energy', label: 'Энергия', align: 'right', render: (r) => fmt(r.energy as number | null) },
            { key: 'stress', label: 'Стресс', align: 'right', render: (r) => fmt(r.stress as number | null) },
          ],
          rows: rows.filter((r) => r.mood !== null || r.energy !== null || r.stress !== null).reverse(),
        }}
      >
        {rows.some((r) => r.mood !== null || r.energy !== null || r.stress !== null) ? (
          <TimeChart rows={rows} series={series} yDomain={[1, 5]} yTicks={[1, 2, 3, 4, 5]} />
        ) : (
          <NoPeriodData what="отметок" />
        )}
      </ChartCard>

      <Card>
        <CardTitle>Последние записи</CardTitle>
        {entries.length ? (
          <ul className="divide-y divide-line">
            {entries.map((e) => (
              <li key={e.date} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-[13px]">
                <button className="w-28 text-left font-medium text-ink hover:underline" onClick={() => setDate(e.date)}>
                  {fmtDate(e.date, 'weekday')}
                </button>
                <span className="tabular text-ink-2">
                  настроение {e.mood ?? '—'} · энергия {e.energy ?? '—'} · стресс {e.stress ?? '—'}
                </span>
                <span className="text-muted">{e.tags.map(tagLabel).join(', ')}</span>
                {e.note && <span className="w-full truncate text-muted">{e.note}</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">Записей пока нет.</p>
        )}
      </Card>
    </div>
  );
}
