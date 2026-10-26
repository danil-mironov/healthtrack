import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router';
import { fmt } from '../../lib/format.ts';
import { cn } from '../../lib/utils.ts';
import type { NormResult, ZoneTone } from '../../lib/analytics/norms.ts';
import { Card, StatusBadge, type Tone } from '../ui/primitives.tsx';

export const NORM_TONE: Record<ZoneTone, Tone> = {
  good: 'good',
  normal: 'good',
  neutral: 'info',
  mild: 'warning',
  bad: 'serious',
  severe: 'critical',
};

/** Zone fills: status hues, softened so the marker stays the strongest mark. */
const ZONE_FILL: Record<ZoneTone, string> = {
  good: 'color-mix(in oklab, var(--good) 75%, var(--surface))',
  normal: 'color-mix(in oklab, var(--good) 50%, var(--surface))',
  neutral: 'color-mix(in oklab, var(--muted) 35%, var(--surface))',
  mild: 'color-mix(in oklab, var(--warning) 60%, var(--surface))',
  bad: 'color-mix(in oklab, var(--serious) 65%, var(--surface))',
  severe: 'color-mix(in oklab, var(--critical) 65%, var(--surface))',
};

export function normBadge(r: NormResult): { tone: Tone; label: string } {
  return r.unreliable ? { tone: 'neutral', label: 'Неполные данные' } : { tone: NORM_TONE[r.zone.tone], label: r.zone.label };
}

/** Reference zones on a scale with a marker at the user's value. */
export function RangeBar({ r }: { r: NormResult }) {
  const [lo, hi] = r.scale;
  const pos = (v: number) => ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * 100;
  const segments: { from: number; to: number; tone: ZoneTone; label: string }[] = [];
  let start = -Infinity;
  for (const z of r.zones) {
    const a = pos(start);
    const b = pos(z.below);
    if (b > a) segments.push({ from: a, to: b, tone: z.tone, label: z.label });
    start = z.below;
  }
  const ticks: { at: number; text: string }[] = [];
  for (const z of r.zones.slice(0, -1)) {
    const at = pos(z.below);
    if (at < 5 || at > 95 || (ticks.length && at - ticks[ticks.length - 1].at < 11)) continue;
    ticks.push({ at, text: fmt(z.below, r.tickDecimals) });
  }
  const marker = pos(r.value);
  return (
    <div className="mt-3" role="img" aria-label={`${r.label}: ${r.display} ${r.unit} — ${r.zone.label}`}>
      <div className="relative h-2.5">
        {segments.map((s, i) => (
          <div
            key={i}
            title={s.label}
            className={cn('absolute inset-y-0', i === 0 && 'rounded-l-full', i === segments.length - 1 && 'rounded-r-full')}
            style={{
              left: `${s.from}%`,
              width: `${s.to - s.from}%`,
              background: ZONE_FILL[s.tone],
              borderLeft: i ? '2px solid var(--surface)' : undefined,
            }}
          />
        ))}
        <div
          className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink"
          style={{ left: `${marker}%`, boxShadow: '0 0 0 2px var(--surface)' }}
          aria-hidden
        />
      </div>
      <div className="relative mt-1 h-4 text-[11px] tabular-nums text-muted" aria-hidden>
        {ticks.map((t) => (
          <span key={t.at} className="absolute -translate-x-1/2" style={{ left: `${t.at}%` }}>
            {t.text}
          </span>
        ))}
      </div>
    </div>
  );
}

export function NormCard({ r }: { r: NormResult }) {
  const badge = normBadge(r);
  return (
    <Card id={`norm-${r.key}`} className="scroll-mt-20">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold leading-tight text-ink">{r.label}</h3>
          <p className="mt-0.5 text-xs text-muted">{r.basis}</p>
        </div>
        <StatusBadge tone={badge.tone} className="shrink-0">
          {badge.label}
        </StatusBadge>
      </div>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-1.5">
        <span className="text-2xl font-semibold tabular-nums tracking-tight text-ink">{r.display}</span>
        {r.unit && <span className="text-sm text-muted">{r.unit}</span>}
      </div>
      <RangeBar r={r} />
      <p className="mt-2 text-[13px] leading-relaxed text-ink-2">
        {r.reference}
        <span className="text-muted"> · {r.source}</span>
      </p>
      {r.note && <p className="mt-1.5 text-xs leading-relaxed text-muted">{r.note}</p>}
      {r.tips.length > 0 && (
        <div className="mt-3 rounded-xl bg-surface-2 px-3 py-2.5">
          <p className="text-[13px] font-medium text-ink">Что сделать</p>
          <ul className="mt-1 list-disc space-y-1 pl-4 text-[13px] leading-relaxed text-ink-2 marker:text-muted">
            {r.tips.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      )}
      {r.link && (
        <Link to={r.link} className="mt-3 inline-flex items-center gap-1 text-[13px] text-accent-ink hover:underline">
          Подробнее <ArrowRight className="size-3.5" />
        </Link>
      )}
    </Card>
  );
}
