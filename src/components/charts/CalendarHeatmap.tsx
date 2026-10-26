import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { addDays, dayNum, isoWeekday, weekStart } from '@shared/time.ts';
import { fmtDate } from '../../lib/format.ts';
import { SEQ } from './palette.ts';

export interface HeatmapProps {
  from: string;
  to: string;
  value: (date: string) => number | null;
  /** Upper bounds of bins 1…n (values above the last bound use the darkest step). */
  thresholds: number[];
  format: (v: number) => string;
  /** Legend text for the lowest/highest bins. */
  legend?: [string, string];
}

const WEEKDAY_LABELS = ['Пн', '', 'Ср', '', 'Пт', '', ''];
const MONTHS = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

/** GitHub-style calendar: one column per week, sequential single-hue ramp. */
export function CalendarHeatmap({ from, to, value, thresholds, format, legend }: HeatmapProps) {
  const [hover, setHover] = useState<{ date: string; v: number | null; x: number; y: number } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const start = weekStart(from);
  const weeks = Math.ceil((dayNum(to) - dayNum(start) + 1) / 7);
  const cell = 12;
  const gap = 2;
  const left = 22;
  const top = 16;
  const width = left + weeks * (cell + gap);
  const height = top + 7 * (cell + gap);

  const cells = useMemo(() => {
    const out: { date: string; x: number; y: number; v: number | null }[] = [];
    for (let w = 0; w < weeks; w++) {
      for (let d = 0; d < 7; d++) {
        const date = addDays(start, w * 7 + d);
        if (date < from || date > to) continue;
        out.push({ date, x: left + w * (cell + gap), y: top + d * (cell + gap), v: value(date) });
      }
    }
    return out;
  }, [weeks, start, from, to, value]);

  const months = useMemo(() => {
    const out: { label: string; x: number }[] = [];
    let last = '';
    for (let w = 0; w < weeks; w++) {
      const date = addDays(start, w * 7);
      const m = date.slice(5, 7);
      if (m !== last) {
        out.push({ label: MONTHS[Number(m) - 1], x: left + w * (cell + gap) });
        last = m;
      }
    }
    return out.filter((m, i) => i === 0 || m.x - out[i - 1].x > 24);
  }, [weeks, start]);

  const color = (v: number | null) => {
    if (v === null) return 'var(--surface-2)';
    const i = thresholds.findIndex((t) => v < t);
    return SEQ[i === -1 ? Math.min(thresholds.length, SEQ.length - 1) : Math.min(i, SEQ.length - 1)];
  };

  // On a phone the year does not fit: start at the latest weeks, scroll left for the past.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [width]);

  return (
    <div className="relative">
      <div ref={scroller} className="overflow-x-auto pb-1">
        <svg width={width} height={height} role="img" aria-label="Календарь активности" className="block">
          {months.map((m) => (
            <text key={m.x} x={m.x} y={10} fontSize={10} fill="var(--muted)">
              {m.label}
            </text>
          ))}
          {WEEKDAY_LABELS.map((l, i) =>
            l ? (
              <text key={i} x={0} y={top + i * (cell + gap) + cell - 2} fontSize={9} fill="var(--muted)">
                {l}
              </text>
            ) : null,
          )}
          {cells.map((c) => (
            <rect
              key={c.date}
              x={c.x}
              y={c.y}
              width={cell}
              height={cell}
              rx={3}
              fill={color(c.v)}
              onPointerEnter={() => setHover({ date: c.date, v: c.v, x: c.x, y: c.y })}
              onPointerLeave={() => setHover(null)}
            >
              <title>{`${fmtDate(c.date, 'weekday')}: ${c.v === null ? 'нет данных' : format(c.v)}`}</title>
            </rect>
          ))}
        </svg>
      </div>
      {hover && (
        <div
          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs shadow-lg"
          style={{ left: hover.x + cell / 2, top: hover.y - 4 }}
        >
          <div className="font-semibold text-ink">{hover.v === null ? 'нет данных' : format(hover.v)}</div>
          <div className="text-muted">{fmtDate(hover.date, 'weekday')}</div>
        </div>
      )}
      {legend && (
        <div className="mt-2 flex items-center justify-end gap-1.5 text-[11px] text-muted">
          <span>{legend[0]}</span>
          {SEQ.slice(0, thresholds.length + 1).map((c) => (
            <span key={c} className="inline-block size-2.5 rounded-[3px]" style={{ background: c }} />
          ))}
          <span>{legend[1]}</span>
        </div>
      )}
    </div>
  );
}

/** Weekday index helper re-exported for callers that build their own grids. */
export const weekdayIndex = (d: string) => isoWeekday(d) - 1;
