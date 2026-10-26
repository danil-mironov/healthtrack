import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, createTestDb, createUser } from './helpers/db.ts';

const ALICE = '33333333-3333-4333-8333-333333333333';
const BOB = '44444444-4444-4444-8444-444444444444';

let db: PGlite;

beforeAll(async () => {
  db = await createTestDb();
  await createUser(db, ALICE, 'alice@example.com');
  await createUser(db, BOB, 'bob@example.com');
}, 60_000);

describe('experiments table', () => {
  it('stores an experiment for the session user only', async () => {
    const { rows } = await asUser(db, ALICE, () =>
      db.query<{ id: string; user_id: string; status: string; skip_dates: string[] }>(
        `insert into public.experiments (title, start_date, end_date, metrics) values ('Без кофе после 14:00', '2026-10-27', '2026-11-09', '{sleep_hours,hrv}') returning *`,
      ),
    );
    expect(rows[0]).toMatchObject({ user_id: ALICE, status: 'active', skip_dates: [] });
    const bob = await asUser(db, BOB, () => db.query('select * from public.experiments'));
    expect(bob.rows).toHaveLength(0);
    const update = await asUser(db, BOB, () => db.query(`update public.experiments set title = 'x' returning id`));
    expect(update.rows).toHaveLength(0);
  });

  it('rejects an end before the start and unknown statuses', async () => {
    await expect(
      asUser(db, ALICE, () => db.query(`insert into public.experiments (title, start_date, end_date) values ('x', '2026-10-27', '2026-10-20')`)),
    ).rejects.toThrow(/check/);
    await expect(
      asUser(db, ALICE, () => db.query(`insert into public.experiments (title, start_date, end_date, status) values ('x', '2026-10-27', '2026-10-28', 'maybe')`)),
    ).rejects.toThrow(/check/);
  });

  it('is removed together with the rest of the data', async () => {
    await asUser(db, ALICE, () => db.query(`select public.delete_my_data('all')`));
    const { rows } = await asUser(db, ALICE, () => db.query('select * from public.experiments'));
    expect(rows).toHaveLength(0);
  });
});
