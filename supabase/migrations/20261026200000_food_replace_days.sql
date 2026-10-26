-- The iOS shortcut is gone (it could only send meal totals); the iPhone app sends the food
-- diary with names. Its syncs re-send whole days, so `p_replace_days` lets a day's entries be
-- replaced: a food deleted in FatSecret disappears from HealthTrack too. Days that are not in the
-- payload are left alone, and the full export keeps plain upserts.

drop function if exists public.upsert_food(jsonb, uuid);

create or replace function public.upsert_food(p_rows jsonb, p_user_id uuid default null, p_replace_days boolean default false)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_user uuid := private.resolve_user(p_user_id);
  v_rows jsonb := coalesce(p_rows, '[]'::jsonb);
  n integer;
begin
  if p_replace_days then
    delete from public.food_entries f
    using (
      select distinct r.source, r.date from jsonb_to_recordset(v_rows) as r(source text, date date)
    ) d
    where f.user_id = v_user and f.source = d.source and f.date = d.date
      and not exists (
        select 1 from jsonb_to_recordset(v_rows) as r(source text, external_id text, date date)
        where r.source = f.source and r.date = f.date and r.external_id = f.external_id
      );
  end if;

  insert into public.food_entries as f (
    user_id, source, external_id, date, eaten_at, meal, food_name, kcal, protein_g, fat_g, carbs_g,
    fiber_g, sugar_g, saturated_fat_g, sodium_mg, cholesterol_mg
  )
  select v_user, r.source, r.external_id, r.date, r.eaten_at, r.meal, r.food_name, r.kcal, r.protein_g,
         r.fat_g, r.carbs_g, r.fiber_g, r.sugar_g, r.saturated_fat_g, r.sodium_mg, r.cholesterol_mg
  from jsonb_to_recordset(v_rows) as r(
    source text, external_id text, date date, eaten_at timestamptz, meal text, food_name text,
    kcal real, protein_g real, fat_g real, carbs_g real, fiber_g real, sugar_g real,
    saturated_fat_g real, sodium_mg real, cholesterol_mg real
  )
  on conflict (user_id, source, external_id) do update set
    date = excluded.date,
    eaten_at = excluded.eaten_at,
    meal = excluded.meal,
    food_name = excluded.food_name,
    kcal = excluded.kcal,
    protein_g = excluded.protein_g,
    fat_g = excluded.fat_g,
    carbs_g = excluded.carbs_g,
    fiber_g = excluded.fiber_g,
    sugar_g = excluded.sugar_g,
    saturated_fat_g = excluded.saturated_fat_g,
    sodium_mg = excluded.sodium_mg,
    cholesterol_mg = excluded.cholesterol_mg;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke execute on function public.upsert_food(jsonb, uuid, boolean) from public, anon;
grant execute on function public.upsert_food(jsonb, uuid, boolean) to authenticated, service_role;

-- Syncs from the iPhone app are logged with their own method.
alter table public.import_runs drop constraint if exists import_runs_method_check;
alter table public.import_runs add constraint import_runs_method_check check (method in ('upload', 'webhook', 'cli', 'app'));
