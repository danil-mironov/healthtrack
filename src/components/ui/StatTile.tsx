import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import type { ReactNode } from 'react';
import { fmtSigned } from '../../lib/format.ts';
import { cn } from '../../lib/utils.ts';
import { Sparkline } from '../charts/Sparkline.tsx';

export interface DeltaProps {
  /** Change vs the comparison period (absolute or %, see `suffix`). */
  value: number | null;
  decimals?: number;
  suffix?: string;
  better?: 'up' | 'down';
  /** Named comparison period, e.g. "к прошлой неделе". */
  vs?: string;
}

export function Delta({ value, decimals = 0, suffix = '', better, vs }: DeltaProps) {
  if (value === null || !Number.isFinite(value)) return null;
  const flat = Math.abs(value) < 10 ** -decimals / 2;
  const up = value > 0;
  const good = flat || !better ? null : (better === 'up') === up;
  const Icon = flat ? Minus : up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className="inline-flex min-w-0 items-center gap-1 text-xs">
      <span
        className={cn(
          'inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap font-medium',
          good === true ? 'text-good-ink' : good === false ? 'text-critical-ink' : 'text-ink-2',
        )}
      >
        <Icon className="size-3.5" aria-hidden />
        {fmtSigned(value, decimals)}
        {suffix}
      </span>
      {vs && <span className="truncate text-muted">{vs}</span>}
    </span>
  );
}

export function StatTile({
  label,
  value,
  unit,
  delta,
  spark,
  sparkColor,
  foot,
  className,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  delta?: DeltaProps;
  spark?: (number | null)[];
  sparkColor?: string;
  foot?: ReactNode;
  className?: string;
}) {
  const showSpark = spark && spark.filter((v) => v !== null).length > 2;
  return (
    <div className={cn('flex min-w-0 flex-col rounded-2xl border border-line bg-surface p-4', className)}>
      <div className="truncate text-[13px] text-ink-2">{label}</div>
      <div className="mt-1 flex items-end justify-between gap-2">
        {/* the unit wraps under a long value instead of truncating it in narrow tiles */}
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-1 gap-y-1">
          <span
            className={cn(
              'max-w-full truncate font-semibold leading-none tracking-tight text-ink',
              typeof value === 'string' && value.length > 7 ? 'text-[21px]' : 'text-[26px]',
            )}
          >
            {value}
          </span>
          {unit && <span className="shrink-0 text-sm text-muted">{unit}</span>}
        </div>
        {/* phones: two tiles per row leave no room for a sparkline next to the value */}
        {showSpark && (
          <div className="hidden shrink-0 sm:block">
            <Sparkline values={spark} color={sparkColor} />
          </div>
        )}
      </div>
      {delta && delta.value !== null && (
        <div className="mt-2 flex min-w-0">
          <Delta {...delta} />
        </div>
      )}
      {foot && <div className={cn('text-xs text-muted', delta && delta.value !== null ? 'mt-0.5' : 'mt-2')}>{foot}</div>}
    </div>
  );
}
