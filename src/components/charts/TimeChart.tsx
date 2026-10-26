import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { fmt, fmtDate } from '../../lib/format.ts';
import { LegendKey, type LegendItem } from './ChartCard.tsx';

export interface SeriesSpec {
  key: string;
  label: string;
  kind: 'bar' | 'line' | 'area' | 'dot' | 'range';
  color: string;
  stack?: string;
  dashed?: boolean;
  /** Draw lines across missing days (default true). */
  connectNulls?: boolean;
  format?: (v: number) => string;
  hideInTooltip?: boolean;
}

export interface Band {
  y1: number;
  y2: number;
  color?: string;
  opacity?: number;
}

export type Row = { date: string } & Record<string, unknown>;

export function axisNumber(v: number): string {
  const a = Math.abs(v);
  if (a >= 1000) return `${fmt(v / 1000, a % 1000 === 0 ? 0 : 1)}k`;
  // fractional ticks (20.5 between 20 and 21) keep their decimal, or labels repeat
  return fmt(v, Math.abs(v % 1) > 1e-9 ? 1 : 0);
}

export function legendFor(series: SeriesSpec[]): LegendItem[] {
  return series.map((s) => ({
    label: s.label,
    color: s.color,
    shape: s.kind === 'line' ? (s.dashed ? 'dash' : 'line') : s.kind === 'dot' ? 'dot' : 'rect',
  }));
}

function TooltipBody({
  active,
  payload,
  label,
  series,
  title,
}: {
  active?: boolean;
  payload?: readonly { payload?: Row }[];
  label?: string | number;
  series: SeriesSpec[];
  title?: (date: string) => string;
}) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload;
  if (!row) return null;
  const items = series.filter((s) => !s.hideInTooltip && row[s.key] !== null && row[s.key] !== undefined);
  if (!items.length) return null;
  return (
    <div className="min-w-[150px] rounded-xl border border-line bg-surface px-3 py-2 text-xs shadow-lg">
      <div className="mb-1.5 text-muted">{title ? title(String(label)) : fmtDate(String(label), 'weekday')}</div>
      <ul className="space-y-1">
        {items.map((s) => {
          const raw = row[s.key];
          const v = Array.isArray(raw)
            ? `${s.format ? s.format(raw[0] as number) : fmt(raw[0] as number)} – ${s.format ? s.format(raw[1] as number) : fmt(raw[1] as number)}`
            : s.format
              ? s.format(raw as number)
              : fmt(raw as number, 1);
          return (
            <li key={s.key} className="flex items-center gap-2">
              <LegendKey color={s.color} shape={s.kind === 'line' ? 'line' : s.kind === 'dot' ? 'dot' : 'rect'} />
              <span className="tabular font-semibold text-ink">{v}</span>
              <span className="text-ink-2">{s.label}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function TimeChart({
  rows,
  series,
  height = 220,
  yDomain,
  yFormat = axisNumber,
  xFormat,
  goal,
  bands,
  tooltipTitle,
  yTicks,
  reversedY,
}: {
  rows: Row[];
  series: SeriesSpec[];
  height?: number;
  yDomain?: [number | string, number | string];
  yFormat?: (v: number) => string;
  xFormat?: (d: string) => string;
  goal?: { value: number; label: string };
  bands?: Band[];
  tooltipTitle?: (date: string) => string;
  yTicks?: number[];
  reversedY?: boolean;
}) {
  const hasBars = series.some((s) => s.kind === 'bar' || s.kind === 'range');
  const xf = xFormat ?? ((d: string) => fmtDate(d, rows.length > 120 ? 'month' : 'short').replace(/ \d{4}$/, ''));
  // the top segment of every stack gets the rounded data-end
  const topOfStack = new Map<string, string>();
  for (const s of series) if (s.stack && s.kind === 'bar') topOfStack.set(s.stack, s.key);
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={rows} margin={{ top: 8, right: 6, bottom: 0, left: -6 }} barCategoryGap={rows.length > 60 ? 1 : '22%'}>
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          <XAxis
            dataKey="date"
            tickFormatter={xf}
            tickLine={false}
            axisLine={{ stroke: 'var(--axis)' }}
            minTickGap={28}
            tickMargin={6}
            interval="preserveStartEnd"
          />
          <YAxis
            width={44}
            tickFormatter={yFormat}
            tickLine={false}
            axisLine={false}
            // bars grow from a zero baseline (negative values still fit)
            domain={yDomain ?? (series.some((x) => x.kind === 'bar') ? [(min: number) => Math.min(0, min), 'auto'] : ['auto', 'auto'])}
            ticks={yTicks}
            reversed={reversedY}
            allowDecimals
          />
          <Tooltip
            content={(p) => <TooltipBody active={p.active} payload={p.payload as never} label={p.label} series={series} title={tooltipTitle} />}
            cursor={hasBars ? { fill: 'var(--surface-2)' } : { stroke: 'var(--axis)', strokeWidth: 1 }}
            isAnimationActive={false}
          />
          {bands?.map((b, i) => (
            <ReferenceArea key={i} y1={b.y1} y2={b.y2} fill={b.color ?? 'var(--good)'} fillOpacity={b.opacity ?? 0.08} stroke="none" ifOverflow="extendDomain" />
          ))}
          {goal && (
            <ReferenceLine
              y={goal.value}
              stroke="var(--ink-2)"
              strokeDasharray="4 4"
              ifOverflow="extendDomain"
              label={{ value: goal.label, position: 'insideTopRight', fill: 'var(--ink-2)', fontSize: 11 }}
            />
          )}
          {series.map((s) => {
            switch (s.kind) {
              case 'bar':
                return (
                  <Bar
                    key={s.key}
                    dataKey={s.key}
                    name={s.label}
                    fill={s.color}
                    stackId={s.stack}
                    maxBarSize={24}
                    radius={!s.stack || topOfStack.get(s.stack) === s.key ? [4, 4, 0, 0] : 0}
                    stroke={s.stack ? 'var(--surface)' : undefined}
                    strokeWidth={s.stack ? 1 : 0}
                    isAnimationActive={false}
                  />
                );
              case 'range':
                return <Bar key={s.key} dataKey={s.key} name={s.label} fill={s.color} maxBarSize={14} radius={4} isAnimationActive={false} />;
              case 'area':
                return (
                  <Area
                    key={s.key}
                    dataKey={s.key}
                    name={s.label}
                    type="monotone"
                    stroke={s.color}
                    strokeWidth={2}
                    fill={s.color}
                    fillOpacity={0.1}
                    connectNulls
                    dot={false}
                    activeDot={{ r: 4, stroke: 'var(--surface)', strokeWidth: 2 }}
                    isAnimationActive={false}
                  />
                );
              case 'dot':
                return (
                  <Line
                    key={s.key}
                    dataKey={s.key}
                    name={s.label}
                    stroke="none"
                    dot={{ r: 3.5, fill: s.color, stroke: 'var(--surface)', strokeWidth: 1.5 }}
                    activeDot={{ r: 5, fill: s.color, stroke: 'var(--surface)', strokeWidth: 2 }}
                    isAnimationActive={false}
                  />
                );
              default:
                return (
                  <Line
                    key={s.key}
                    dataKey={s.key}
                    name={s.label}
                    type="monotone"
                    stroke={s.color}
                    strokeWidth={2}
                    strokeDasharray={s.dashed ? '5 4' : undefined}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    dot={false}
                    connectNulls={s.connectNulls ?? true}
                    activeDot={{ r: 4, fill: s.color, stroke: 'var(--surface)', strokeWidth: 2 }}
                    isAnimationActive={false}
                  />
                );
            }
          })}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
