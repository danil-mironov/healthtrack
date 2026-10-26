import { BarChart3, Table2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn } from '../../lib/utils.ts';

export interface LegendItem {
  label: string;
  color: string;
  shape?: 'rect' | 'line' | 'dot' | 'dash';
}

export function Legend({ items, className }: { items: LegendItem[]; className?: string }) {
  return (
    <ul className={cn('flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-2', className)}>
      {items.map((it) => (
        <li key={it.label} className="flex items-center gap-1.5">
          <LegendKey {...it} />
          {it.label}
        </li>
      ))}
    </ul>
  );
}

export function LegendKey({ color, shape = 'rect' }: { color: string; shape?: LegendItem['shape'] }) {
  if (shape === 'line') return <span className="inline-block h-0.5 w-3.5 rounded-full" style={{ background: color }} aria-hidden />;
  if (shape === 'dash')
    return <span className="inline-block h-0 w-3.5 border-t-2 border-dashed" style={{ borderColor: color }} aria-hidden />;
  if (shape === 'dot') return <span className="inline-block size-2 rounded-full" style={{ background: color }} aria-hidden />;
  return <span className="inline-block size-2.5 rounded-[3px]" style={{ background: color }} aria-hidden />;
}

export interface TableColumn<Row> {
  key: string;
  label: string;
  render: (row: Row) => ReactNode;
  align?: 'left' | 'right';
}

export interface TableSpec<Row = Record<string, unknown>> {
  columns: TableColumn<Row>[];
  rows: Row[];
}

export function DataTable<Row>({ columns, rows, maxHeight = 340 }: TableSpec<Row> & { maxHeight?: number }) {
  return (
    <div className="overflow-auto rounded-xl border border-line" style={{ maxHeight }}>
      <table className="w-full text-[13px]">
        <thead className="sticky top-0 bg-surface-2 text-ink-2">
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={cn('px-3 py-2 font-medium', c.align === 'right' ? 'text-right' : 'text-left')}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="tabular">
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-line">
              {columns.map((c) => (
                <td key={c.key} className={cn('px-3 py-1.5 text-ink', c.align === 'right' ? 'text-right' : 'text-left')}>
                  {c.render(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Chart container: title, optional legend (shown for 2+ series) and a table-view toggle —
 * the accessible twin of every chart.
 */
export function ChartCard<Row>({
  title,
  sub,
  legend,
  right,
  table,
  children,
  className,
}: {
  title: ReactNode;
  sub?: ReactNode;
  legend?: LegendItem[];
  right?: ReactNode;
  table?: TableSpec<Row>;
  children: ReactNode;
  className?: string;
}) {
  const [asTable, setAsTable] = useState(false);
  return (
    <figure className={cn('min-w-0 rounded-2xl border border-line bg-surface p-4 sm:p-5', className)}>
      <figcaption className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[15px] font-semibold leading-tight text-ink">{title}</div>
          {sub && <div className="mt-0.5 text-[13px] text-muted">{sub}</div>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {right}
          {table && (
            <button
              type="button"
              onClick={() => setAsTable((v) => !v)}
              aria-pressed={asTable}
              title={asTable ? 'Показать график' : 'Показать таблицей'}
              className="rounded-lg p-1.5 text-muted hover:bg-surface-2 hover:text-ink"
            >
              {asTable ? <BarChart3 className="size-4" /> : <Table2 className="size-4" />}
            </button>
          )}
        </div>
      </figcaption>
      {legend && legend.length >= 2 && !asTable && <Legend items={legend} className="mb-3" />}
      {asTable && table ? <DataTable {...table} /> : children}
    </figure>
  );
}
