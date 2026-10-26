// Writes normalised batches to Supabase in chunks. Works with any supabase-js client:
// the browser (user session, RLS) or the Edge Function (service role + explicit user id).

import { strongWorkoutRow, type StrongWorkout } from './strong.ts';
import type { NormalizedBatch } from './types.ts';

interface DbError {
  message: string;
}

/** The subset of SupabaseClient used here (keeps _shared free of supabase-js imports). */
export interface DbLike {
  from(table: string): {
    upsert(rows: unknown[], options?: { onConflict?: string }): PromiseLike<{ error: DbError | null }>;
  };
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: DbError | null }>;
}

export interface PersistProgress {
  step: string;
  done: number;
  total: number;
}

export interface PersistResult {
  daily: number;
  sleep: number;
  rings: number;
  food: number;
  workouts: number;
}

function chunks<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function chunksByDay<T extends { date: string }>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  for (const row of [...arr].sort((a, b) => a.date.localeCompare(b.date))) {
    if (cur.length >= size && cur[cur.length - 1].date !== row.date) {
      out.push(cur);
      cur = [];
    }
    cur.push(row);
  }
  if (cur.length) out.push(cur);
  return out;
}

function check(error: DbError | null, what: string): void {
  if (error) throw new Error(`${what}: ${error.message}`);
}

export interface PersistOptions {
  /** The batch holds complete days of the food diary: entries missing from it are deleted. */
  replaceFoodDays?: boolean;
}

export async function persistBatch(
  db: DbLike,
  userId: string,
  batch: NormalizedBatch,
  onProgress?: (p: PersistProgress) => void,
  options: PersistOptions = {},
): Promise<PersistResult> {
  const withUser = <T extends object>(rows: T[]) => rows.map((r) => ({ ...r, user_id: userId }));
  const plan: { step: string; table: string; rows: object[]; conflict: string; size: number }[] = [
    { step: 'Дневные показатели', table: 'daily_metrics', rows: withUser(batch.daily), conflict: 'user_id,metric,date', size: 1000 },
    { step: 'Сон', table: 'sleep_nights', rows: withUser(batch.sleep), conflict: 'user_id,date', size: 500 },
    { step: 'Кольца активности', table: 'activity_rings', rows: withUser(batch.rings), conflict: 'user_id,date', size: 500 },
  ];
  const total = plan.reduce((a, p) => a + p.rows.length, 0) + batch.food.length + batch.workouts.length;
  let done = 0;
  for (const p of plan) {
    for (const part of chunks(p.rows, p.size)) {
      const { error } = await db.from(p.table).upsert(part, { onConflict: p.conflict });
      check(error, p.table);
      done += part.length;
      onProgress?.({ step: p.step, done, total });
    }
  }
  // Food goes through an RPC that can replace whole days (migrations/…_food_replace_days.sql).
  // Chunks are cut on day boundaries, so a day is never replaced from half of its entries.
  for (const part of chunksByDay(batch.food, 500)) {
    const { error } = await db.rpc('upsert_food', { p_rows: part, p_user_id: userId, p_replace_days: options.replaceFoodDays ?? false });
    check(error, 'food_entries');
    done += part.length;
    onProgress?.({ step: 'Питание', done, total });
  }
  for (const part of chunks(batch.workouts, 200)) {
    const { error } = await db.rpc('upsert_workouts', { p_rows: part, p_user_id: userId });
    check(error, 'workouts');
    done += part.length;
    onProgress?.({ step: 'Тренировки', done, total });
  }
  const p = batch.profile;
  if (p && (p.birth_date || p.sex || p.height_cm)) {
    const { error } = await db.rpc('apply_profile_hints', {
      p_birth_date: p.birth_date ?? null,
      p_sex: p.sex ?? null,
      p_height_cm: p.height_cm ?? null,
      p_user_id: userId,
    });
    check(error, 'profile');
  }
  return {
    daily: batch.daily.length,
    sleep: batch.sleep.length,
    rings: batch.rings.length,
    food: batch.food.length,
    workouts: batch.workouts.length,
  };
}

export async function persistStrong(
  db: DbLike,
  userId: string,
  workouts: StrongWorkout[],
  timeZone: string,
  onProgress?: (p: PersistProgress) => void,
): Promise<{ workouts: number; sets: number }> {
  const items = workouts
    .map((w) => ({ workout: strongWorkoutRow(w, timeZone), sets: w.sets }))
    .filter((x) => x.workout !== null);
  let sets = 0;
  let done = 0;
  for (const part of chunks(items, 40)) {
    const { data, error } = await db.rpc('import_strong', { p_workouts: part, p_user_id: userId });
    check(error, 'strong');
    sets += Number((data as { sets?: number } | null)?.sets ?? 0);
    done += part.length;
    onProgress?.({ step: 'Strong', done, total: items.length });
  }
  return { workouts: items.length, sets };
}
