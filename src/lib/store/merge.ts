// Client-side twin of private.merge_workout (SQL) for local mode: the same session arriving from
// several apps (same local start, or within 90 seconds) is merged instead of duplicated.

import type { WorkoutRow } from '@shared/types.ts';
import type { Workout } from '../data/types.ts';

const STRENGTH = new Set(['strength', 'functional_strength', 'core']);
const family = (t: string | null | undefined) => (t && STRENGTH.has(t) ? 'strength' : (t ?? 'other'));
const pick = <T>(incoming: T | null | undefined, existing: T | null | undefined): T | null => (incoming ?? existing ?? null) as T | null;

export function mergeWorkout(workouts: Map<string, Workout>, row: WorkoutRow, newId: () => string): string {
  const t = Date.parse(row.start_at);
  let match: Workout | null = null;
  // 1) same local wall-clock start — independent of the time zone used to convert Strong CSV
  if (row.local_start) {
    for (const w of workouts.values()) {
      if (w.local_start === row.local_start && family(w.activity_type) === family(row.activity_type)) {
        match = w;
        break;
      }
    }
  }
  // 2) otherwise a session of the same family starting within 90 seconds
  let best = Infinity;
  if (!match) {
    for (const w of workouts.values()) {
      const diff = Math.abs(Date.parse(w.start_at) - t);
      if (diff <= 90_000 && diff < best && family(w.activity_type) === family(row.activity_type)) {
        match = w;
        best = diff;
      }
    }
  }
  if (!match) {
    const id = newId();
    workouts.set(id, { ...row, id, metadata: row.metadata ?? {} });
    return id;
  }
  const w = match;
  const source =
    w.source === 'strong' || row.source === 'strong' ? 'strong' : w.source === 'apple_health' ? 'apple_health' : (row.source ?? w.source);
  workouts.set(w.id, {
    ...w,
    end_at: pick(row.end_at, w.end_at),
    local_start: w.local_start ?? row.local_start,
    tz_offset_min: w.tz_offset_min ?? row.tz_offset_min,
    source,
    source_name: w.source_name ?? row.source_name,
    external_id: w.external_id ?? row.external_id,
    activity_type: w.source === 'strong' ? w.activity_type : (row.activity_type ?? w.activity_type),
    name: pick(row.name, w.name),
    duration_min: pick(row.duration_min, w.duration_min),
    distance_km: pick(row.distance_km, w.distance_km),
    active_kcal: pick(row.active_kcal, w.active_kcal),
    avg_hr: pick(row.avg_hr, w.avg_hr),
    min_hr: pick(row.min_hr, w.min_hr),
    max_hr: pick(row.max_hr, w.max_hr),
    avg_mets: pick(row.avg_mets, w.avg_mets),
    elevation_m: pick(row.elevation_m, w.elevation_m),
    indoor: pick(row.indoor, w.indoor),
    hr_zones: pick(row.hr_zones, w.hr_zones),
    metadata: { ...w.metadata, ...(row.metadata ?? {}) },
  });
  return w.id;
}
