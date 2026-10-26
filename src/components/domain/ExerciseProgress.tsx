import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router';
import { MUSCLE_LABELS } from '../../lib/analytics/muscles.ts';
import { progressRows, type ProgressHighlight, type ProgressMetric, type ProgressRow, type ProgressState } from '../../lib/analytics/training.ts';
import { fmt, fmtDate, fmtSigned, plural } from '../../lib/format.ts';
import { C, DOMAIN } from '../charts/palette.ts';
import { TimeChart, type SeriesSpec } from '../charts/TimeChart.tsx';
import { Card, StatusBadge, type Tone } from '../ui/primitives.tsx';

export const PROGRESS_METRICS: Record<ProgressMetric, { label: string; point: string; unit: string; decimals: number }> = {
  e1rm: { label: '1ПМ', point: 'Оценочный 1ПМ', unit: 'кг', decimals: 1 },
  weight: { label: 'Вес', point: 'Рабочий вес', unit: 'кг', decimals: 1 },
  volume: { label: 'Объём', point: 'Объём за тренировку', unit: 'кг', decimals: 0 },
};

export const PROGRESS_STATE: Record<ProgressState, { label: string; tone: Tone }> = {
  growing: { label: 'Растёт', tone: 'good' },
  plateau: { label: 'Плато', tone: 'warning' },
  declining: { label: 'Снижается', tone: 'serious' },
  stable: { label: 'Стабильно', tone: 'neutral' },
};

/** Sessions as points, the smoothed trend as a line, new bests highlighted. */
export function progressSeries(metric: ProgressMetric): SeriesSpec[] {
  const m = PROGRESS_METRICS[metric];
  const format = (v: number) => `${fmt(v, m.decimals)} ${m.unit}`;
  return [
    { key: 'value', label: m.point, kind: 'dot', color: C.deemph, format },
    { key: 'trend', label: 'Тренд', kind: 'line', color: DOMAIN.training, connectNulls: false, format },
    { key: 'pr', label: 'Рекорд', kind: 'dot', color: C.orange, format },
  ];
}

export function ProgressChart({ rows, metric, height = 220 }: { rows: ProgressRow[]; metric: ProgressMetric; height?: number }) {
  // Day labels: month names would repeat on a long axis ("май, май, июнь")
  const xFormat = rows.length > 400 ? (d: string) => `${fmtDate(d, 'axis')}.${d.slice(2, 4)}` : (d: string) => fmtDate(d, 'short');
  return <TimeChart rows={rows} series={progressSeries(metric)} height={height} xFormat={xFormat} />;
}

/** Small multiple for the training page: one exercise, its e1RM trend over the window. */
export function ProgressCard({ item, from, to }: { item: ProgressHighlight; from: string; to: string }) {
  const { summary, points, change, state } = item;
  const href = `/training/exercise/${encodeURIComponent(summary.name)}`;
  const level = change?.end ?? points.at(-1)?.trend ?? null;
  const badge = PROGRESS_STATE[state];
  return (
    <Card className="flex flex-col">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Link to={href} className="line-clamp-2 text-[15px] font-semibold leading-tight text-ink hover:underline">
            {summary.name}
          </Link>
          <p className="mt-0.5 text-xs text-muted">
            {MUSCLE_LABELS[summary.muscle]} · {summary.sessions} {plural(summary.sessions, 'тренировка', 'тренировки', 'тренировок')}
          </p>
        </div>
        <StatusBadge tone={badge.tone} className="shrink-0">
          {badge.label}
        </StatusBadge>
      </div>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-2">
        <span className="text-2xl font-semibold tabular-nums tracking-tight text-ink">{fmt(level, 1)}</span>
        <span className="text-sm text-muted">кг 1ПМ</span>
        {change && (
          <span className="text-[13px] tabular-nums text-ink-2">
            {fmtSigned(change.abs, 1)} кг ({fmtSigned(change.pct, 1)} %)
            {change.records ? ` · ${change.records} ${plural(change.records, 'рекорд', 'рекорда', 'рекордов')}` : ''}
          </span>
        )}
      </div>
      <div className="mt-2 flex-1">
        <ProgressChart rows={progressRows(points, from, to)} metric="e1rm" height={130} />
      </div>
      <Link to={href} className="mt-2 inline-flex items-center gap-1 self-start text-[13px] text-accent-ink hover:underline">
        Подробнее <ArrowRight className="size-3.5" />
      </Link>
    </Card>
  );
}
