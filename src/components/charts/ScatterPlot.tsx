import { CartesianGrid, ReferenceLine, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from 'recharts';
import { fmtDate } from '../../lib/format.ts';
import { axisNumber } from './TimeChart.tsx';

export interface ScatterPoint {
  date: string;
  x: number;
  y: number;
}

export function ScatterPlot({
  points,
  slope,
  intercept,
  xLabel,
  yLabel,
  xFormat,
  yFormat,
  color = 'var(--accent)',
  height = 280,
}: {
  points: ScatterPoint[];
  slope: number | null;
  intercept: number | null;
  xLabel: string;
  yLabel: string;
  xFormat: (v: number) => string;
  yFormat: (v: number) => string;
  color?: string;
  height?: number;
}) {
  const xs = points.map((p) => p.x);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <ScatterChart margin={{ top: 8, right: 12, bottom: 18, left: -4 }}>
          <CartesianGrid stroke="var(--grid)" />
          <XAxis
            type="number"
            dataKey="x"
            domain={['auto', 'auto']}
            tickFormatter={(v: number) => axisNumber(v)}
            tickLine={false}
            axisLine={{ stroke: 'var(--axis)' }}
            label={{ value: xLabel, position: 'insideBottom', offset: -12, fill: 'var(--muted)', fontSize: 11 }}
          />
          <YAxis
            type="number"
            dataKey="y"
            domain={['auto', 'auto']}
            tickFormatter={(v: number) => axisNumber(v)}
            tickLine={false}
            axisLine={false}
            width={48}
            label={{ value: yLabel, angle: -90, position: 'insideLeft', offset: 14, fill: 'var(--muted)', fontSize: 11 }}
          />
          <Tooltip
            cursor={{ stroke: 'var(--axis)' }}
            isAnimationActive={false}
            content={(p) => {
              const row = (p.payload?.[0] as { payload?: ScatterPoint } | undefined)?.payload;
              if (!p.active || !row) return null;
              return (
                <div className="rounded-xl border border-line bg-surface px-3 py-2 text-xs shadow-lg">
                  <div className="mb-1 text-muted">{fmtDate(row.date, 'weekday')}</div>
                  <div>
                    <span className="font-semibold text-ink">{xFormat(row.x)}</span> <span className="text-ink-2">{xLabel}</span>
                  </div>
                  <div>
                    <span className="font-semibold text-ink">{yFormat(row.y)}</span> <span className="text-ink-2">{yLabel}</span>
                  </div>
                </div>
              );
            }}
          />
          {slope !== null && intercept !== null && points.length > 2 && (
            <ReferenceLine
              segment={[
                { x: minX, y: intercept + slope * minX },
                { x: maxX, y: intercept + slope * maxX },
              ]}
              stroke="var(--ink-2)"
              strokeWidth={2}
              ifOverflow="extendDomain"
            />
          )}
          <Scatter data={points} fill={color} fillOpacity={0.55} stroke="var(--surface)" strokeWidth={1.5} isAnimationActive={false} />
        </ScatterChart>
      </ResponsiveContainer>
    </div>
  );
}
