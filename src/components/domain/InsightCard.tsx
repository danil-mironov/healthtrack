import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router';
import { CATEGORY_LABELS, type Insight } from '../../lib/insights/engine.ts';
import { cn } from '../../lib/utils.ts';
import { ToneIcon, type Tone } from '../ui/primitives.tsx';

const TONE: Record<Insight['severity'], Tone> = { good: 'good', info: 'info', warning: 'warning', critical: 'critical' };
const SEVERITY_LABEL: Record<Insight['severity'], string> = { good: 'Хорошо', info: 'Совет', warning: 'Внимание', critical: 'Важно' };

export function InsightCard({ insight, compact }: { insight: Insight; compact?: boolean }) {
  const body = (
    <div className={cn('flex gap-3 rounded-2xl border border-line bg-surface p-4 transition-colors', insight.link && 'hover:bg-surface-2')}>
      <ToneIcon tone={TONE[insight.severity]} className="mt-0.5 size-5" />
      <div className="min-w-0 flex-1">
        <div className="mb-0.5 flex items-center gap-2 text-[11px] uppercase tracking-wide text-muted">
          <span>{SEVERITY_LABEL[insight.severity]}</span>
          <span aria-hidden>·</span>
          <span>{CATEGORY_LABELS[insight.category]}</span>
        </div>
        <div className="text-[15px] font-semibold leading-snug text-ink">{insight.title}</div>
        <p className={cn('mt-1 text-[13px] leading-relaxed text-ink-2', compact && 'line-clamp-3')}>{insight.text}</p>
        {insight.action && !compact && (
          <p className="mt-2 rounded-xl bg-surface-2 px-3 py-2 text-[13px] leading-relaxed text-ink">
            <span className="font-medium">Что сделать: </span>
            {insight.action}
          </p>
        )}
      </div>
      {insight.link && <ChevronRight className="mt-1 size-4 shrink-0 text-muted" aria-hidden />}
    </div>
  );
  return insight.link ? (
    <Link to={insight.link} className="block">
      {body}
    </Link>
  ) : (
    body
  );
}
