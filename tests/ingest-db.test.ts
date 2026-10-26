// End-to-end: parsers → persist layer → real Postgres schema (PGlite), as the ingest Edge
// Function runs it (service role + explicit user id).

import type { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { readAppleHealthExport } from '../supabase/functions/_shared/apple-health-reader.ts';
import { normalizeHae } from '../supabase/functions/_shared/hae.ts';
import { persistBatch, persistStrong, type DbLike } from '../supabase/functions/_shared/persist.ts';
import { normalizeShortcut } from '../supabase/functions/_shared/shortcut.ts';
import { parseShortcutText } from '../supabase/functions/_shared/shortcut-text.ts';
import { parseStrongCsv } from '../supabase/functions/_shared/strong.ts';
import { createTestDb, createUser } from './helpers/db.ts';

const USER = '33333333-3333-4333-8333-333333333333';
let db: PGlite;

/** Minimal PostgREST stand-in: strict column check, upsert via jsonb_populate_recordset, named-arg RPC. */
function postgrestLike(pg: PGlite): DbLike {
  const columns = new Map<string, Set<string>>();
  async function cols(table: string) {
    if (!columns.has(table)) {
      const { rows } = await pg.query<{ column_name: string }>(
        `select column_name from information_schema.columns where table_schema = 'public' and table_name = $1`,
        [table],
      );
      columns.set(table, new Set(rows.map((r) => r.column_name)));
    }
    return columns.get(table)!;
  }
  const asService = async <T>(fn: () => Promise<T>) => {
    await pg.exec(`set role service_role; select set_config('request.jwt.claim.role', 'service_role', false);`);
    try {
      return await fn();
    } finally {
      await pg.exec(`reset role;`);
    }
  };
  return {
    from: (table: string) => ({
      upsert: async (rows: unknown[], options?: { onConflict?: string }) => {
        try {
          const known = await cols(table);
          const keys = [...new Set(rows.flatMap((r) => Object.keys(r as object)))];
          const unknown = keys.filter((k) => !known.has(k));
          if (unknown.length) return { error: { message: `Could not find the '${unknown[0]}' column of '${table}'` } };
          const conflict = options?.onConflict ?? '';
          const updates = keys.filter((k) => !conflict.split(',').includes(k)).map((k) => `${k} = excluded.${k}`);
          await asService(() =>
            pg.query(
              `insert into public.${table} (${keys.join(', ')})
               select ${keys.join(', ')} from jsonb_populate_recordset(null::public.${table}, $1::jsonb)
               on conflict (${conflict}) do update set ${updates.join(', ')}`,
              [JSON.stringify(rows)],
            ),
          );
          return { error: null };
        } catch (e) {
          return { error: { message: (e as Error).message } };
        }
      },
    }),
    rpc: async (fn: string, args: Record<string, unknown> = {}) => {
      try {
        const entries = Object.entries(args);
        const sqlArgs = entries.map(([k, v], i) => `${k} => $${i + 1}${v !== null && typeof v === 'object' ? '::jsonb' : ''}`);
        const params = entries.map(([, v]) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v));
        const { rows } = await asService(() => pg.query<{ r: unknown }>(`select public.${fn}(${sqlArgs.join(', ')}) as r`, params));
        return { data: rows[0]?.r ?? null, error: null };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } };
      }
    },
  };
}

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name));

async function* once(buf: Uint8Array) {
  yield buf;
}

beforeAll(async () => {
  db = await createTestDb();
  await createUser(db, USER, 'ingest@example.com');
}, 60_000);

describe('ingest pipeline against the real schema', () => {
  it('stores a parsed Apple Health export', async () => {
    const xml = new Uint8Array(fixture('export_sample.xml'));
    const batch = await readAppleHealthExport(once(xml), xml.length);
    const res = await persistBatch(postgrestLike(db), USER, batch);
    expect(res).toMatchObject({ sleep: 1, rings: 1, food: 1, workouts: 2 });
    const steps = await db.query<{ value: number }>(`select value from public.daily_metrics where user_id = $1 and metric = 'steps'`, [USER]);
    expect(steps.rows[0].value).toBe(1650);
    const profile = await db.query<{ sex: string; height_cm: string }>(`select sex, height_cm from public.profiles where id = $1`, [USER]);
    expect(profile.rows[0]).toMatchObject({ sex: 'female', height_cm: '168.0' });
    const food = await db.query<{ meal: string; food_name: string }>(`select meal, food_name from public.food_entries where user_id = $1`, [USER]);
    expect(food.rows).toEqual([{ meal: 'breakfast', food_name: 'Овсянка с бананом' }]);
  });

  it('merges Strong CSV workouts into the Apple Health copy and attaches sets', async () => {
    const parsed = parseStrongCsv(fixture('strong_sample.csv').toString('utf8'));
    // the fixture export was recorded in MSK (+03:00), the same zone the profile uses
    const res = await persistStrong(postgrestLike(db), USER, parsed.workouts, 'Europe/Moscow');
    expect(res).toEqual({ workouts: 3, sets: 10 });
    const { rows } = await db.query<{ name: string; source: string; active_kcal: number; sets: number }>(
      `select w.name, w.source, w.active_kcal, count(s.id)::int as sets
       from public.workouts w left join public.strength_sets s on s.workout_id = w.id
       where w.user_id = $1 and w.activity_type = 'strength'
       group by w.id order by w.start_at`,
      [USER],
    );
    // "Push Day" exists once: energy measured by the watch, sets from the CSV
    expect(rows[0]).toEqual({ name: 'Push Day', source: 'strong', active_kcal: 338, sets: 5 });
    expect(rows).toHaveLength(3);
    // importing the same CSV again changes nothing
    await persistStrong(postgrestLike(db), USER, parsed.workouts, 'Europe/Moscow');
    const again = await db.query<{ n: number }>(`select count(*)::int as n from public.strength_sets where user_id = $1`, [USER]);
    expect(again.rows[0].n).toBe(10);
  });

  it('merges Strong CSV converted with a wrong time zone via the local start time', async () => {
    const csv = `Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,RPE
2026-09-10 19:00:00,"Late",1h,"Leg Press",1,100,10,0,0,`;
    const hk = {
      daily: [],
      sleep: [],
      rings: [],
      food: [],
      meta: { records: 0, sources: [], metrics: {}, skippedTypes: {}, ignored: {}, warnings: [] },
      workouts: [
        {
          start_at: '2026-09-10T16:00:00.000Z',
          end_at: '2026-09-10T17:00:00.000Z',
          local_start: '2026-09-10 19:00:00',
          tz_offset_min: 180,
          source: 'strong' as const,
          source_name: 'Strong',
          external_id: 'strong:2026-09-10 19:00:00',
          activity_type: 'strength',
          name: 'Late',
          duration_min: 60,
          distance_km: null,
          active_kcal: 200,
          avg_hr: null,
          min_hr: null,
          max_hr: null,
          avg_mets: null,
          elevation_m: null,
          indoor: true,
          hr_zones: null,
          metadata: {},
        },
      ],
    };
    await persistBatch(postgrestLike(db), USER, hk);
    // profile zone still at the UTC default → the CSV instant is 3 h off, yet it must merge
    await persistStrong(postgrestLike(db), USER, parseStrongCsv(csv).workouts, 'UTC');
    const { rows } = await db.query<{ n: number; kcal: number; sets: number }>(
      `select count(distinct w.id)::int as n, max(w.active_kcal) as kcal, count(s.id)::int as sets
       from public.workouts w left join public.strength_sets s on s.workout_id = w.id
       where w.user_id = $1 and w.local_start = '2026-09-10 19:00:00'`,
      [USER],
    );
    expect(rows[0]).toEqual({ n: 1, kcal: 200, sets: 1 });
  });

  it('upserts Health Auto Export payloads idempotently', async () => {
    const payload = {
      data: {
        metrics: [
          { name: 'step_count', units: 'count', data: [{ date: '2026-09-01 00:00:00 +0300', qty: 2000 }] },
          { name: 'resting_heart_rate', units: 'count/min', data: [{ date: '2026-09-02 00:00:00 +0300', qty: 57 }] },
        ],
        workouts: [{ id: 'X', name: 'Outdoor Run', start: '2026-09-03 07:00:20 +0300', end: '2026-09-03 07:30:00 +0300', duration: 1780, activeEnergyBurned: { qty: 330, units: 'kcal' } }],
      },
    };
    for (let i = 0; i < 2; i++) await persistBatch(postgrestLike(db), USER, normalizeHae(payload));
    const steps = await db.query<{ value: number }>(`select value from public.daily_metrics where user_id = $1 and metric = 'steps' and date = '2026-09-01'`, [USER]);
    // a later, complete daily total replaces the export's value
    expect(steps.rows).toEqual([{ value: 2000 }]);
    const runs = await db.query<{ n: number; kcal: number }>(
      `select count(*)::int as n, max(active_kcal) as kcal from public.workouts where user_id = $1 and activity_type = 'running'`,
      [USER],
    );
    // the run from the export (07:00:00) and from HAE (07:00:20) are one session
    expect(runs.rows[0]).toEqual({ n: 1, kcal: 330 });
  });

  it('accepts iOS Shortcuts payloads', async () => {
    await persistBatch(postgrestLike(db), USER, normalizeShortcut({ days: [{ date: '2026-09-05', weight: 70.1, sleep_hours: 7.25 }] }));
    const w = await db.query<{ value: number }>(`select value from public.daily_metrics where user_id = $1 and metric = 'weight' and date = '2026-09-05'`, [USER]);
    const s = await db.query<{ asleep_min: number }>(`select asleep_min from public.sleep_nights where user_id = $1 and date = '2026-09-05'`, [USER]);
    expect(w.rows[0].value).toBe(70.1);
    expect(s.rows[0].asleep_min).toBe(435);
  });

  it('keeps either meal totals from the shortcut or single foods from the export per day', async () => {
    const sync = (kcal: number[], day = '2026-09-10') =>
      parseShortcutText(
        [
          'HEALTHTRACK/1',
          `since: ${day} 00:00:00 +0300`,
          '#calories_in start',
          ...kcal.map((_, i) => `${day} ${i ? '13' : '08'}:00:00 +0300`),
          '#calories_in value',
          ...kcal.map(String),
          '#calories_in unit',
          ...kcal.map(() => 'kcal'),
          '#calories_in source',
          ...kcal.map(() => 'fatsecret'),
        ].join('\n'),
      ).batch;
    const rows = async (day = '2026-09-10') =>
      (
        await db.query<{ external_id: string; meal: string; kcal: number }>(
          `select external_id, meal, kcal from public.food_entries where user_id = $1 and date = $2 order by eaten_at, external_id`,
          [USER, day],
        )
      ).rows;
    const db_ = postgrestLike(db);

    await persistBatch(db_, USER, sync([400]));
    expect(await rows()).toEqual([{ external_id: 'meal:2026-09-10T05:00:00.000Z', meal: 'breakfast', kcal: 400 }]);
    // the next sync rewrites the day: breakfast edited, lunch added
    await persistBatch(db_, USER, sync([450, 600]));
    expect((await rows()).map((r) => [r.meal, r.kcal])).toEqual([
      ['breakfast', 450],
      ['lunch', 600],
    ]);

    // a full export brings single foods: they replace the meal totals of that day
    const food = (id: string, kcal: number) => ({
      source: 'fatsecret', external_id: id, date: '2026-09-10', eaten_at: '2026-09-10T05:00:00.000Z', meal: 'breakfast', food_name: id,
      kcal, protein_g: null, fat_g: null, carbs_g: null, fiber_g: null, sugar_g: null, saturated_fat_g: null, sodium_mg: null, cholesterol_mg: null,
    });
    const exportBatch = { daily: [], sleep: [], workouts: [], rings: [], food: [food('A', 300), food('B', 150)], meta: normalizeShortcut({ days: [] }).meta };
    await persistBatch(db_, USER, exportBatch);
    expect((await rows()).map((r) => r.external_id)).toEqual(['A', 'B']);
    // and later syncs no longer add totals to that day, but do to the next one
    await persistBatch(db_, USER, sync([450, 600]));
    await persistBatch(db_, USER, sync([700], '2026-09-11'));
    expect((await rows()).map((r) => r.external_id)).toEqual(['A', 'B']);
    expect(await rows('2026-09-11')).toEqual([{ external_id: 'meal:2026-09-11T05:00:00.000Z', meal: 'breakfast', kcal: 700 }]);
  });

  it('rejects rows with unknown columns like PostgREST does', async () => {
    const res = await postgrestLike(db).from('daily_metrics').upsert([{ user_id: USER, metric: 'x', date: '2026-01-01', value: 1, bogus: 1 }], { onConflict: 'user_id,metric,date' });
    expect(res.error?.message).toMatch(/bogus/);
  });
});
