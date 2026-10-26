import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { PageHeader } from '../app/AppLayout.tsx';
import { WithData, type PageCtx } from '../app/WithData.tsx';
import { NormCard, normBadge } from '../components/domain/NormCard.tsx';
import { Card, CardTitle, ToneIcon } from '../components/ui/primitives.tsx';
import { NORM_GROUPS, byPriority, evaluateNorms, isDeviation, type NormResult } from '../lib/analytics/norms.ts';
import { plural } from '../lib/format.ts';

export default function NormsPage() {
  return (
    <>
      <PageHeader title="Нормы" sub="Ваши показатели против справочных диапазонов для вашего возраста и пола — и что сделать, если что-то выбивается" />
      <WithData>{(ctx) => <Norms {...ctx} />}</WithData>
    </>
  );
}

type Filter = 'all' | 'off' | 'ok';

function Norms({ data, range }: PageCtx) {
  const report = useMemo(() => evaluateNorms(data, range), [data, range]);
  const [filter, setFilter] = useState<Filter>('all');
  const { hash } = useLocation();
  useEffect(() => {
    if (hash) document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [hash, report]);

  const counted = report.results.filter((r) => !r.unreliable);
  const off = counted.filter((r) => isDeviation(r.zone.tone)).sort(byPriority);
  const okCount = counted.length - off.length;
  const shown = (r: NormResult) => filter === 'all' || (!r.unreliable && (filter === 'off') === isDeviation(r.zone.tone));
  const who =
    report.age !== null && report.sex
      ? `${report.sex === 'female' ? 'Женщина' : 'Мужчина'}, ${report.age} ${plural(report.age, 'год', 'года', 'лет')}`
      : null;

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card>
          <CardTitle sub={who ? `${who} — нормы подобраны по возрасту и полу` : undefined}>Сводка за период</CardTitle>
          {!who && (
            <p className="mb-3 rounded-xl bg-surface-2 px-3 py-2 text-[13px] text-ink-2">
              Укажите пол и дату рождения в <Link to="/settings" className="text-accent-ink hover:underline">настройках</Link> — часть норм зависит от них.
            </p>
          )}
          <dl className="grid grid-cols-3 gap-3">
            <Count label="В норме" value={okCount} />
            <Count label="Вне нормы" value={off.length} />
            <Count label="Нет данных" value={report.missing.length} />
          </dl>
        </Card>
        <Card className="lg:col-span-2">
          <CardTitle sub="Самые заметные отклонения и первый шаг к норме">С чего начать</CardTitle>
          {off.length ? (
            <ul className="divide-y divide-line">
              {off.slice(0, 4).map((r) => (
                <li key={r.key} className="py-2.5 first:pt-0 last:pb-0">
                  <a href={`#norm-${r.key}`} onClick={() => setFilter('all')} className="group flex gap-2.5">
                    <ToneIcon tone={normBadge(r).tone} className="mt-0.5" />
                    <span className="min-w-0">
                      <span className="block text-sm text-ink group-hover:underline">
                        <span className="font-medium">{r.label}</span>
                        <span className="text-muted">
                          {' '}
                          · {r.display}
                          {r.unit ? ` ${r.unit}` : ''} · {r.zone.label.toLowerCase()}
                        </span>
                      </span>
                      {r.tips[0] && <span className="mt-0.5 block text-[13px] leading-relaxed text-ink-2">{r.tips[0]}</span>}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="py-4 text-sm text-muted">Все показатели, по которым есть данные, — в пределах нормы.</p>
          )}
        </Card>
      </div>

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Фильтр">
        {(
          [
            ['all', `Все · ${report.results.length}`],
            ['off', `Вне нормы · ${off.length}`],
            ['ok', `В норме · ${okCount}`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setFilter(key)}
            aria-pressed={filter === key}
            className={
              filter === key
                ? 'rounded-full border border-accent bg-accent-soft px-3 py-1 text-xs text-accent-ink'
                : 'rounded-full border border-line px-3 py-1 text-xs text-ink-2 hover:bg-surface-2'
            }
          >
            {label}
          </button>
        ))}
      </div>

      {NORM_GROUPS.map((g) => {
        const items = report.results.filter((r) => r.group === g.key && shown(r));
        if (!items.length) return null;
        return (
          <section key={g.key}>
            <h2 className="mb-3 text-lg font-semibold">{g.label}</h2>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {items.map((r) => (
                <NormCard key={r.key} r={r} />
              ))}
            </div>
          </section>
        );
      })}

      {report.missing.length > 0 && filter === 'all' && (
        <Card>
          <CardTitle sub="Эти нормы появятся, когда будут данные">Нет данных</CardTitle>
          <ul className="space-y-2">
            {report.missing.map((m) => (
              <li key={m.key} className="text-[13px] leading-relaxed">
                <span className="font-medium text-ink">{m.label}</span>
                <span className="text-ink-2"> — {m.hint}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <p className="text-xs leading-relaxed text-muted">
        Справочные диапазоны — для здоровых взрослых, по данным ВОЗ, профильных ассоциаций и исследований (источник указан в каждой карточке). Это не диагноз:
        носимые устройства измеряют приблизительно, а при стойких отклонениях или плохом самочувствии стоит обратиться к врачу.
      </p>
    </div>
  );
}

function Count({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="text-2xl font-semibold tabular-nums text-ink">{value}</dd>
    </div>
  );
}
