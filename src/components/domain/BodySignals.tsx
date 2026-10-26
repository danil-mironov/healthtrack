import { useEffect, useMemo, useRef } from 'react';
import { useLocation } from 'react-router';
import type { Signal, SignalEpisode, SignalMetric } from '@shared/early-warning.ts';
import { latestAssessment, recentEpisodes } from '../../lib/analytics/signals.ts';
import type { HealthData } from '../../lib/data/dataset.ts';
import { fmt, fmtDate, plural } from '../../lib/format.ts';
import { Card, CardTitle, StatusBadge, ToneIcon, type Tone } from '../ui/primitives.tsx';

const SHORT: Record<SignalMetric, { label: string; unit: string; decimals: number }> = {
  resting_hr: { label: 'Пульс в покое', unit: 'уд/мин', decimals: 0 },
  hrv: { label: 'HRV', unit: 'мс', decimals: 0 },
  respiratory_rate: { label: 'Дыхание', unit: 'вд/мин', decimals: 1 },
  wrist_temp: { label: 'Запястье', unit: '°C', decimals: 2 },
  spo2: { label: 'SpO₂', unit: '%', decimals: 1 },
};

const LEVEL: Record<'none' | 'watch' | 'warning', { tone: Tone; label: string }> = {
  none: { tone: 'good', label: 'В норме' },
  watch: { tone: 'warning', label: 'Наблюдать' },
  warning: { tone: 'serious', label: 'Внимание' },
};

function period(e: SignalEpisode): string {
  if (e.from === e.to) return fmtDate(e.from);
  return e.from.slice(0, 7) === e.to.slice(0, 7) ? `${Number(e.from.slice(8))}–${fmtDate(e.to)}` : `${fmtDate(e.from)} – ${fmtDate(e.to)}`;
}

function SignalTile({ s }: { s: Signal }) {
  const m = SHORT[s.metric];
  return (
    <div className="rounded-xl bg-surface-2 p-3">
      <div className="flex items-center justify-between gap-2 text-xs text-muted">
        <span>{m.label}</span>
        {s.level > 0 && <ToneIcon tone={s.level === 2 ? 'serious' : 'warning'} className="size-3.5" />}
      </div>
      <div className="mt-1 flex items-baseline gap-1">
        <span className="text-lg font-semibold tabular-nums text-ink">{fmt(s.value, m.decimals)}</span>
        <span className="text-xs text-muted">{m.unit}</span>
      </div>
      <div className="text-xs text-muted">
        норма {fmt(s.baseline, m.decimals)} · <span className={s.level ? 'text-ink-2' : undefined}>{s.change}</span>
      </div>
    </div>
  );
}

/** This morning's signs of illness or poor recovery and the episodes of the last half-year. */
export function BodySignals({ data }: { data: HealthData }) {
  const a = useMemo(() => latestAssessment(data), [data]);
  const episodes = useMemo(() => recentEpisodes(data), [data]);
  const ref = useRef<HTMLDivElement>(null);
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === '#signals') ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [hash, a]);

  const warnings = episodes.filter((e) => e.level === 'warning').length;
  return (
    <div id="signals" ref={ref} className="scroll-mt-20">
      <Card>
        <CardTitle
          sub={a ? `Ночь на ${fmtDate(a.date, 'weekday')} в сравнении с вашей нормой за 2 месяца` : 'Ранние признаки болезни и плохого восстановления'}
          right={a ? <StatusBadge tone={LEVEL[a.level].tone}>{LEVEL[a.level].label}</StatusBadge> : undefined}
        >
          Сигналы организма
        </CardTitle>
        {!a ? (
          <p className="text-sm text-muted">Нужны ночные замеры Apple Watch (пульс покоя, HRV, дыхание) хотя бы за 2–3 недели — тогда появится ваша норма.</p>
        ) : (
          <>
            <p className="text-[15px] font-semibold text-ink">{a.title}</p>
            {a.body && <p className="mt-1 text-[13px] leading-relaxed text-ink-2">{a.body}</p>}
            {a.advice.length > 0 && (
              <ul className="mt-2 list-disc space-y-1 rounded-xl bg-surface-2 py-2.5 pl-7 pr-3 text-[13px] leading-relaxed text-ink-2 marker:text-muted">
                {a.advice.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            )}
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
              {a.signals.map((s) => (
                <SignalTile key={s.metric} s={s} />
              ))}
            </div>
          </>
        )}
        <div className="mt-4 border-t border-line pt-3">
          <p className="text-[13px] font-medium text-ink">
            За полгода{' '}
            <span className="font-normal text-muted">
              · {warnings ? `${warnings} ${plural(warnings, 'предупреждение', 'предупреждения', 'предупреждений')}` : 'без предупреждений'}
            </span>
          </p>
          {episodes.length ? (
            <ul className="mt-2 space-y-1.5">
              {episodes.slice(0, 8).map((e) => (
                <li key={e.from} className="flex items-start gap-2 text-[13px]">
                  <ToneIcon tone={LEVEL[e.level].tone} className="mt-0.5 size-3.5" />
                  <span className="w-24 shrink-0 tabular-nums text-ink-2">{period(e)}</span>
                  <span className="text-ink">{e.title}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-[13px] text-muted">Заметных отклонений не было.</p>
          )}
          <p className="mt-3 text-xs leading-relaxed text-muted">
            Каждое утро пульс покоя, HRV, частота дыхания, температура запястья и SpO₂ сравниваются с вашей нормой за 2 месяца. Предупреждение — когда сразу несколько
            показателей похожи на начало болезни или 3 ночи из 4 восстановление хуже обычного; тогда же приложение на iPhone присылает уведомление. Сверьте эпизоды с тем,
            когда вы болели или сильно уставали. Это не диагноз.
          </p>
        </div>
      </Card>
    </div>
  );
}
