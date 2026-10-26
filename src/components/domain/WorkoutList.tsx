import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import type { HealthData, WorkoutView } from '../../lib/data/dataset.ts';
import { fmt, fmtClock, fmtDate, fmtDuration } from '../../lib/format.ts';
import { activityInfo } from '@shared/workout-types.ts';
import { cn } from '../../lib/utils.ts';

function workoutTitle(w: WorkoutView): string {
  const label = activityInfo(w.activity_type).label;
  if (!w.name || /^\d+$/.test(w.name)) return w.name ? `${label} · ${w.name}` : label;
  return w.name;
}

export function WorkoutList({ data, workouts, expandable = true }: { data: HealthData; workouts: WorkoutView[]; expandable?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!workouts.length) return <p className="py-6 text-center text-sm text-muted">Нет тренировок за период</p>;
  return (
    <ul className="divide-y divide-line">
      {workouts.map((w) => {
        const sets = data.sets.filter((s) => s.workout_id === w.id);
        const exercises = [...new Set(sets.sort((a, b) => a.exercise_order - b.exercise_order).map((s) => s.exercise))];
        const isOpen = open === w.id;
        return (
          <li key={w.id} className="py-3">
            <button
              className={cn('flex w-full items-center gap-3 text-left', !(expandable && sets.length) && 'cursor-default')}
              onClick={() => expandable && sets.length && setOpen(isOpen ? null : w.id)}
              aria-expanded={expandable && sets.length ? isOpen : undefined}
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-ink">{workoutTitle(w)}</div>
                <div className="text-xs text-muted">
                  {fmtDate(w.date, 'weekday')}, {fmtClock(w.startMinutes)} · {fmtDuration(w.duration_min)}
                  {sets.length ? ` · ${exercises.length} упр., ${sets.filter((s) => s.set_type !== 'warmup').length} подх.` : ''}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-4 text-right text-xs tabular text-ink-2">
                {w.distance_km ? <span>{fmt(w.distance_km, 1)} км</span> : null}
                {w.avg_hr ? <span>♥ {fmt(w.avg_hr)}</span> : null}
                {w.active_kcal ? <span>{fmt(w.active_kcal)} ккал</span> : null}
                {expandable && sets.length > 0 && <ChevronDown className={cn('size-4 text-muted transition-transform', isOpen && 'rotate-180')} />}
              </div>
            </button>
            {isOpen && (
              <div className="mt-3 grid gap-2 rounded-xl bg-surface-2 p-3 sm:grid-cols-2">
                {exercises.map((ex) => (
                  <div key={ex} className="text-[13px]">
                    <Link to={`/training/exercise/${encodeURIComponent(ex)}`} className="font-medium text-ink hover:underline">
                      {ex}
                    </Link>
                    <div className="tabular text-ink-2">
                      {sets
                        .filter((s) => s.exercise === ex)
                        .map((s) =>
                          s.weight_kg || s.reps
                            ? `${s.set_type === 'warmup' ? 'р: ' : ''}${fmt(s.weight_kg, 1)}×${fmt(s.reps)}`
                            : s.distance_km
                              ? `${fmt(s.distance_km, 1)} км`
                              : s.seconds
                                ? fmtDuration(s.seconds / 60)
                                : '',
                        )
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
