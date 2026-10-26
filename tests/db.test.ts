import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asServiceRole, asUser, createTestDb, createUser } from './helpers/db.ts';

const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';

let db: PGlite;

beforeAll(async () => {
  db = await createTestDb();
  await createUser(db, ALICE, 'alice@example.com');
  await createUser(db, BOB, 'bob@example.com');
}, 60_000);

describe('schema', () => {
  it('creates a profile for every new auth user', async () => {
    const { rows } = await db.query<{ id: string; display_name: string }>('select id, display_name from public.profiles order by display_name');
    expect(rows.map((r) => r.display_name)).toEqual(['alice', 'bob']);
  });

  it('isolates users with row level security', async () => {
    await asUser(db, ALICE, () =>
      db.query(`insert into public.daily_metrics (user_id, metric, date, value) values ($1, 'steps', '2026-10-01', 12000)`, [ALICE]),
    );
    const bobRows = await asUser(db, BOB, () => db.query('select * from public.daily_metrics'));
    expect(bobRows.rows).toHaveLength(0);
    await expect(
      asUser(db, BOB, () => db.query(`insert into public.daily_metrics (user_id, metric, date, value) values ($1, 'steps', '2026-10-02', 1)`, [ALICE])),
    ).rejects.toThrow(/row-level security/);
  });

  it('defaults user_id to the session user', async () => {
    await asUser(db, BOB, () => db.query(`insert into public.daily_metrics (metric, date, value) values ('weight', '2026-10-01', 80.5)`));
    const { rows } = await asUser(db, BOB, () => db.query<{ user_id: string }>('select user_id from public.daily_metrics'));
    expect(rows[0].user_id).toBe(BOB);
  });

  it('returns compact tuples from get_daily_metrics', async () => {
    const { rows } = await asUser(db, ALICE, () => db.query<{ data: unknown[] }>(`select public.get_daily_metrics() as data`));
    expect(rows[0].data).toEqual([['steps', '2026-10-01', 12000, null, null]]);
  });
});

describe('workout merging', () => {
  const strong = {
    start_at: '2026-10-20T13:51:36Z',
    end_at: '2026-10-20T15:24:44Z',
    local_start: '2026-10-20 16:51:36',
    source: 'strong',
    source_name: 'Strong',
    external_id: 'strong:2026-10-20 16:51:36',
    activity_type: 'strength',
    name: '2',
    duration_min: 93,
    metadata: {},
  };

  it('merges the same session arriving from Apple Health and Strong', async () => {
    await asUser(db, ALICE, () =>
      db.query(`select public.upsert_workouts($1::jsonb)`, [
        JSON.stringify([{ ...strong, source: 'strong', name: '2', active_kcal: 310, avg_hr: 120, duration_min: 93.14 }]),
      ]),
    );
    // Health Auto Export re-sends it 30 seconds off, typed as functional strength
    await asUser(db, ALICE, () =>
      db.query(`select public.upsert_workouts($1::jsonb)`, [
        JSON.stringify([{ ...strong, start_at: '2026-10-20T13:52:06Z', source: 'hae', activity_type: 'functional_strength', name: null, max_hr: 151 }]),
      ]),
    );
    const { rows } = await asUser(db, ALICE, () => db.query<Record<string, unknown>>('select * from public.workouts'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: 'strong', activity_type: 'strength', name: '2', active_kcal: 310, avg_hr: 120, max_hr: 151 });
  });

  it('does not merge different activities that start close together', async () => {
    await asUser(db, ALICE, () =>
      db.query(`select public.upsert_workouts($1::jsonb)`, [
        JSON.stringify([{ start_at: '2026-10-20T13:52:00Z', source: 'apple_health', activity_type: 'walking', duration_min: 20 }]),
      ]),
    );
    const { rows } = await asUser(db, ALICE, () => db.query('select * from public.workouts'));
    expect(rows).toHaveLength(2);
  });

  it('replaces sets on Strong re-import (idempotent)', async () => {
    const payload = [
      {
        workout: strong,
        sets: [
          { exercise: 'Bench Press (Barbell)', exercise_order: 1, set_order: 1, weight_kg: 60, reps: 8 },
          { exercise: 'Bench Press (Barbell)', exercise_order: 1, set_order: 2, weight_kg: 60, reps: 7 },
          { exercise: 'Lat Pulldown (Cable)', exercise_order: 2, set_order: 1, weight_kg: 50, reps: 10 },
        ],
      },
    ];
    for (let i = 0; i < 2; i++) {
      const { rows } = await asUser(db, ALICE, () => db.query<{ r: unknown }>(`select public.import_strong($1::jsonb) as r`, [JSON.stringify(payload)]));
      expect(rows[0].r).toEqual({ workouts: 1, sets: 3 });
    }
    const sets = await asUser(db, ALICE, () => db.query<{ data: unknown[][] }>(`select public.get_strength_sets() as data`));
    expect(sets.rows[0].data).toHaveLength(3);
    const workouts = await asUser(db, ALICE, () => db.query(`select * from public.workouts where activity_type = 'strength'`));
    expect(workouts.rows).toHaveLength(1);
  });

  it('lets the service role act for a user only via p_user_id', async () => {
    const res = await asServiceRole(db, () =>
      db.query<{ n: number }>(`select public.upsert_workouts($1::jsonb, $2) as n`, [
        JSON.stringify([{ start_at: '2026-10-24T11:05:15Z', source: 'hae', activity_type: 'soccer', duration_min: 138 }]),
        BOB,
      ]),
    );
    expect(res.rows[0].n).toBe(1);
    const bob = await asUser(db, BOB, () => db.query(`select * from public.workouts`));
    expect(bob.rows).toHaveLength(1);
    // A regular user cannot write into someone else's account through p_user_id
    await asUser(db, BOB, () =>
      db.query(`select public.upsert_workouts($1::jsonb, $2)`, [
        JSON.stringify([{ start_at: '2026-10-25T11:05:15Z', source: 'manual', activity_type: 'running' }]),
        ALICE,
      ]),
    );
    const alice = await asUser(db, ALICE, () => db.query(`select * from public.workouts where activity_type = 'running'`));
    expect(alice.rows).toHaveLength(0);
  });

  it('rejects anonymous callers', async () => {
    await expect(db.query(`select public.upsert_workouts('[]'::jsonb)`)).rejects.toThrow(/authentication required/);
  });
});

describe('profile hints and data deletion', () => {
  it('fills only empty profile fields', async () => {
    await asUser(db, ALICE, () => db.query(`update public.profiles set height_cm = 180 where id = $1`, [ALICE]));
    await asUser(db, ALICE, () => db.query(`select public.apply_profile_hints('1991-02-03', 'male', 175)`));
    const { rows } = await asUser(db, ALICE, () => db.query<Record<string, unknown>>('select birth_date, sex, height_cm from public.profiles'));
    expect(rows[0]).toMatchObject({ sex: 'male', height_cm: '180.0' });
    expect(String(rows[0].birth_date)).toContain('1991');
  });

  it('deletes only the caller data', async () => {
    await asUser(db, ALICE, () => db.query(`select public.delete_my_data('all')`));
    const alice = await asUser(db, ALICE, () => db.query('select * from public.workouts'));
    const bob = await asUser(db, BOB, () => db.query('select * from public.workouts'));
    expect(alice.rows).toHaveLength(0);
    // soccer (via service role) + running (Bob's own call, p_user_id ignored)
    expect(bob.rows).toHaveLength(2);
  });
});
