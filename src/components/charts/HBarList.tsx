import type { ReactNode } from 'react';

export interface HBarItem {
  key: string;
  label: ReactNode;
  value: number;
  display: string;
  /** Optional target band [min, max] drawn behind the bar. */
  band?: [number, number];
  sub?: ReactNode;
}

/** Horizontal bars for ranked categories — one color for every bar (nominal categories). */
export function HBarList({ items, color, max: maxProp, bandLabel }: { items: HBarItem[]; color: string; max?: number; bandLabel?: string }) {
  const max = maxProp ?? Math.max(1, ...items.map((i) => Math.max(i.value, i.band?.[1] ?? 0))) * 1.05;
  return (
    <div>
      <ul className="space-y-2.5">
        {items.map((it) => (
          <li key={it.key} className="grid grid-cols-[minmax(84px,34%)_1fr_auto] items-center gap-3 text-[13px]">
            <div className="min-w-0">
              <div className="truncate text-ink">{it.label}</div>
              {it.sub && <div className="truncate text-xs text-muted">{it.sub}</div>}
            </div>
            <div className="relative h-2.5 rounded-full bg-surface-2">
              {it.band && (
                <div
                  className="absolute inset-y-[-3px] rounded-[3px] border border-dashed"
                  style={{
                    left: `${(it.band[0] / max) * 100}%`,
                    width: `${((it.band[1] - it.band[0]) / max) * 100}%`,
                    borderColor: 'var(--good)',
                    background: 'color-mix(in oklab, var(--good) 8%, transparent)',
                  }}
                  aria-hidden
                />
              )}
              <div className="relative h-full rounded-full" style={{ width: `${Math.min(100, (it.value / max) * 100)}%`, background: color }} />
            </div>
            <div className="tabular text-right font-medium text-ink">{it.display}</div>
          </li>
        ))}
      </ul>
      {bandLabel && (
        <div className="mt-3 flex items-center gap-1.5 text-xs text-muted">
          <span className="inline-block h-2.5 w-4 rounded-[3px] border border-dashed" style={{ borderColor: 'var(--good)' }} aria-hidden />
          {bandLabel}
        </div>
      )}
    </div>
  );
}
