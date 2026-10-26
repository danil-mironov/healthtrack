-- HealthTrack schema
--
-- Every table is per-user and protected by row level security. Data reaches the database in
-- two ways:
--   * the web app (supabase-js with the user's session, RLS applies);
--   * the `ingest` Edge Function (service role + an explicit user id resolved from an API token).
-- RPCs that accept `p_user_id` only honour it for the service role (see private.resolve_user).

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function private.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Returns the acting user: the session user, or `p_user_id` when called with the service role.
create or replace function private.resolve_user(p_user_id uuid)
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is not null then
    return v_uid;
  end if;
  if p_user_id is not null
     and (current_user in ('service_role', 'postgres') or coalesce(auth.role(), '') = 'service_role') then
    return p_user_id;
  end if;
  raise exception 'authentication required' using errcode = '42501';
end;
$$;

-- Workouts from different apps describe the same session if they start within 90 s and belong
-- to the same family (Strong logs "strength", the watch may say "functional_strength").
create or replace function private.activity_family(p_type text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_type in ('strength', 'functional_strength', 'core') then 'strength'
    else coalesce(p_type, 'other')
  end;
$$;

-- ---------------------------------------------------------------------------
-- Profiles & goals
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  birth_date date,
  sex text check (sex in ('male', 'female')),
  height_cm numeric(5, 1) check (height_cm between 50 and 260),
  timezone text not null default 'UTC',
  goal_weight_kg numeric(5, 1) check (goal_weight_kg between 20 and 400),
  goal_steps integer not null default 10000 check (goal_steps between 0 and 100000),
  goal_sleep_hours numeric(3, 1) not null default 8 check (goal_sleep_hours between 3 and 14),
  goal_exercise_min integer not null default 30 check (goal_exercise_min between 0 and 600),
  goal_active_kcal integer check (goal_active_kcal between 0 and 10000),
  goal_kcal integer check (goal_kcal between 500 and 10000),
  goal_protein_g integer check (goal_protein_g between 0 and 1000),
  goal_workouts_per_week integer not null default 3 check (goal_workouts_per_week between 0 and 14),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger profiles_touch before update on public.profiles
  for each row execute function private.touch_updated_at();

create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- ---------------------------------------------------------------------------
-- Daily metrics (long format: one row per user, metric and local day)
-- ---------------------------------------------------------------------------

create table public.daily_metrics (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  metric text not null check (metric ~ '^[a-z0-9_]{1,40}$'),
  date date not null,
  value double precision not null,
  min double precision,
  max double precision,
  samples integer,
  source text,
  updated_at timestamptz not null default now(),
  primary key (user_id, metric, date)
);

create index daily_metrics_user_date_idx on public.daily_metrics (user_id, date);

create trigger daily_metrics_touch before update on public.daily_metrics
  for each row execute function private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Sleep (one row per night, attributed to the wake-up day)
-- ---------------------------------------------------------------------------

create table public.sleep_nights (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  date date not null,
  sleep_start timestamptz,
  sleep_end timestamptz,
  in_bed_start timestamptz,
  in_bed_end timestamptz,
  asleep_min real not null default 0,
  in_bed_min real,
  deep_min real,
  core_min real,
  rem_min real,
  awake_min real,
  unspecified_min real,
  nap_min real,
  tz_offset_min smallint,
  source text,
  updated_at timestamptz not null default now(),
  primary key (user_id, date)
);

create trigger sleep_nights_touch before update on public.sleep_nights
  for each row execute function private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Apple Fitness activity rings
-- ---------------------------------------------------------------------------

create table public.activity_rings (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  date date not null,
  move_kcal real,
  move_goal real,
  exercise_min real,
  exercise_goal real,
  stand_hours real,
  stand_goal real,
  updated_at timestamptz not null default now(),
  primary key (user_id, date)
);

create trigger activity_rings_touch before update on public.activity_rings
  for each row execute function private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Workouts (Apple Watch, Strong, Health Auto Export…) and strength sets (Strong CSV)
-- ---------------------------------------------------------------------------

create table public.workouts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  start_at timestamptz not null,
  end_at timestamptz,
  local_start text,
  tz_offset_min smallint,
  source text not null check (source in ('apple_health', 'strong', 'hae', 'shortcut', 'manual')),
  source_name text,
  external_id text,
  activity_type text not null,
  name text,
  duration_min real,
  distance_km real,
  active_kcal real,
  avg_hr real,
  min_hr real,
  max_hr real,
  avg_mets real,
  elevation_m real,
  indoor boolean,
  hr_zones jsonb,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, start_at)
);

create index workouts_user_start_idx on public.workouts (user_id, start_at desc);

create trigger workouts_touch before update on public.workouts
  for each row execute function private.touch_updated_at();

create table public.strength_sets (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  workout_id uuid not null references public.workouts (id) on delete cascade,
  performed_at timestamptz not null,
  exercise text not null,
  exercise_order smallint not null,
  set_order smallint not null,
  set_type text not null default 'normal' check (set_type in ('normal', 'warmup', 'drop', 'failure')),
  weight_kg real,
  reps real,
  distance_km real,
  seconds real,
  rpe real,
  notes text
);

create index strength_sets_user_exercise_idx on public.strength_sets (user_id, exercise, performed_at);
create index strength_sets_workout_idx on public.strength_sets (workout_id);

-- ---------------------------------------------------------------------------
-- Food diary (FatSecret via Apple Health food correlations)
-- ---------------------------------------------------------------------------

create table public.food_entries (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  source text not null,
  external_id text not null,
  date date not null,
  eaten_at timestamptz,
  meal text,
  food_name text,
  kcal real,
  protein_g real,
  fat_g real,
  carbs_g real,
  fiber_g real,
  sugar_g real,
  saturated_fat_g real,
  sodium_mg real,
  cholesterol_mg real,
  updated_at timestamptz not null default now(),
  unique (user_id, source, external_id)
);

create index food_entries_user_date_idx on public.food_entries (user_id, date);

create trigger food_entries_touch before update on public.food_entries
  for each row execute function private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Daily check-in journal (mood, energy, stress, tags)
-- ---------------------------------------------------------------------------

create table public.journal_entries (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  date date not null,
  mood smallint check (mood between 1 and 5),
  energy smallint check (energy between 1 and 5),
  stress smallint check (stress between 1 and 5),
  tags text[] not null default '{}',
  note text check (char_length(note) <= 2000),
  updated_at timestamptz not null default now(),
  primary key (user_id, date)
);

create trigger journal_entries_touch before update on public.journal_entries
  for each row execute function private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Personal API tokens for automations (only the SHA-256 hash is stored)
-- ---------------------------------------------------------------------------

create table public.api_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  token_prefix text not null check (char_length(token_prefix) <= 16),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create index api_tokens_user_idx on public.api_tokens (user_id);

-- ---------------------------------------------------------------------------
-- Import history and AI reports
-- ---------------------------------------------------------------------------

create table public.import_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  source text not null,
  method text not null check (method in ('upload', 'webhook', 'cli')),
  status text not null default 'running' check (status in ('running', 'success', 'error')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  stats jsonb not null default '{}'::jsonb,
  error text
);

create index import_runs_user_started_idx on public.import_runs (user_id, started_at desc);

create table public.ai_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  period_start date not null,
  period_end date not null,
  model text not null,
  content text not null,
  usage jsonb
);

create index ai_reports_user_created_idx on public.ai_reports (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.daily_metrics enable row level security;
alter table public.sleep_nights enable row level security;
alter table public.activity_rings enable row level security;
alter table public.workouts enable row level security;
alter table public.strength_sets enable row level security;
alter table public.food_entries enable row level security;
alter table public.journal_entries enable row level security;
alter table public.api_tokens enable row level security;
alter table public.import_runs enable row level security;
alter table public.ai_reports enable row level security;

create policy "own profile" on public.profiles
  for all to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

create policy "own rows" on public.daily_metrics
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own rows" on public.sleep_nights
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own rows" on public.activity_rings
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own rows" on public.workouts
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own rows" on public.strength_sets
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own rows" on public.food_entries
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own rows" on public.journal_entries
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own rows" on public.api_tokens
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own rows" on public.import_runs
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- AI reports are written by the Edge Function only; users can read and delete them.
create policy "read own" on public.ai_reports
  for select to authenticated using (user_id = (select auth.uid()));
create policy "delete own" on public.ai_reports
  for delete to authenticated using (user_id = (select auth.uid()));

-- Explicit grants (do not rely on auto-exposure of new tables).
revoke all on all tables in schema public from anon;
grant select, insert, update, delete on all tables in schema public to authenticated;
revoke insert, update on public.ai_reports from authenticated;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- RPC: bulk reads (a single JSON value is not subject to the API max_rows limit)
-- ---------------------------------------------------------------------------

-- Rows are compact tuples: [metric, date, value, min, max]
create or replace function public.get_daily_metrics(
  p_from date default null,
  p_to date default null,
  p_metrics text[] default null
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(jsonb_build_array(m.metric, m.date, m.value, m.min, m.max) order by m.metric, m.date),
    '[]'::jsonb
  )
  from public.daily_metrics m
  where m.user_id = (select auth.uid())
    and (p_from is null or m.date >= p_from)
    and (p_to is null or m.date <= p_to)
    and (p_metrics is null or m.metric = any (p_metrics));
$$;

-- Rows: [workout_id, performed_at, exercise, exercise_order, set_order, set_type, weight_kg, reps, distance_km, seconds, rpe]
create or replace function public.get_strength_sets(p_from date default null)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_array(s.workout_id, s.performed_at, s.exercise, s.exercise_order, s.set_order, s.set_type,
                        s.weight_kg, s.reps, s.distance_km, s.seconds, s.rpe)
      order by s.performed_at, s.exercise_order, s.set_order
    ),
    '[]'::jsonb
  )
  from public.strength_sets s
  where s.user_id = (select auth.uid())
    and (p_from is null or s.performed_at >= p_from);
$$;

create or replace function public.data_summary()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'daily_metrics', (select jsonb_build_object('rows', count(*), 'from', min(date), 'to', max(date), 'metrics', count(distinct metric))
                      from public.daily_metrics where user_id = (select auth.uid())),
    'sleep_nights', (select jsonb_build_object('rows', count(*), 'from', min(date), 'to', max(date))
                     from public.sleep_nights where user_id = (select auth.uid())),
    'workouts', (select jsonb_build_object('rows', count(*), 'from', min(start_at)::date, 'to', max(start_at)::date)
                 from public.workouts where user_id = (select auth.uid())),
    'strength_sets', (select jsonb_build_object('rows', count(*), 'from', min(performed_at)::date, 'to', max(performed_at)::date)
                      from public.strength_sets where user_id = (select auth.uid())),
    'food_entries', (select jsonb_build_object('rows', count(*), 'from', min(date), 'to', max(date))
                     from public.food_entries where user_id = (select auth.uid())),
    'activity_rings', (select jsonb_build_object('rows', count(*), 'from', min(date), 'to', max(date))
                       from public.activity_rings where user_id = (select auth.uid()))
  );
$$;

-- ---------------------------------------------------------------------------
-- RPC: writes with merge semantics
-- ---------------------------------------------------------------------------

-- Inserts or merges one workout. The same session often arrives from several places (Strong
-- writes it to Apple Health, the watch records heart rate, Health Auto Export re-sends it), so a
-- workout of the same family with the same local start, or starting within 90 s, is updated
-- instead of duplicated.
create or replace function private.merge_workout(p_user uuid, p_row jsonb)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  r record;
  v_id uuid;
begin
  select * into r from jsonb_to_record(p_row) as x(
    start_at timestamptz, end_at timestamptz, local_start text, tz_offset_min smallint, source text,
    source_name text, external_id text, activity_type text, name text, duration_min real, distance_km real,
    active_kcal real, avg_hr real, min_hr real, max_hr real, avg_mets real, elevation_m real, indoor boolean,
    hr_zones jsonb, metadata jsonb
  );
  if r.start_at is null then
    raise exception 'workout.start_at is required';
  end if;

  -- 1) Same local wall-clock start (Strong CSV vs. its Apple Health copy): works even when the
  --    profile time zone used to convert the CSV is wrong.
  if r.local_start is not null then
    select w.id into v_id
    from public.workouts w
    where w.user_id = p_user
      and w.local_start = r.local_start
      and private.activity_family(w.activity_type) = private.activity_family(coalesce(r.activity_type, 'other'))
    limit 1;
  end if;
  -- 2) Otherwise a session of the same family starting within 90 seconds.
  if v_id is null then
    select w.id into v_id
    from public.workouts w
    where w.user_id = p_user
      and w.start_at between r.start_at - interval '90 seconds' and r.start_at + interval '90 seconds'
      and private.activity_family(w.activity_type) = private.activity_family(coalesce(r.activity_type, 'other'))
    order by abs(extract(epoch from (w.start_at - r.start_at)))
    limit 1;
  end if;

  if v_id is null then
    insert into public.workouts (
      user_id, start_at, end_at, local_start, tz_offset_min, source, source_name, external_id, activity_type,
      name, duration_min, distance_km, active_kcal, avg_hr, min_hr, max_hr, avg_mets, elevation_m, indoor,
      hr_zones, metadata
    ) values (
      p_user, r.start_at, r.end_at, r.local_start, r.tz_offset_min, coalesce(r.source, 'manual'), r.source_name,
      r.external_id, coalesce(r.activity_type, 'other'), r.name, r.duration_min, r.distance_km, r.active_kcal,
      r.avg_hr, r.min_hr, r.max_hr, r.avg_mets, r.elevation_m, r.indoor, r.hr_zones, coalesce(r.metadata, '{}'::jsonb)
    )
    on conflict (user_id, start_at) do update set end_at = excluded.end_at
    returning id into v_id;
  else
    update public.workouts w set
      end_at = coalesce(r.end_at, w.end_at),
      local_start = coalesce(w.local_start, r.local_start),
      tz_offset_min = coalesce(w.tz_offset_min, r.tz_offset_min),
      -- Strong is the richest source for strength sessions; Apple Health beats re-sent copies.
      source = case
        when w.source = 'strong' or r.source = 'strong' then 'strong'
        when w.source = 'apple_health' then 'apple_health'
        else coalesce(r.source, w.source)
      end,
      source_name = coalesce(w.source_name, r.source_name),
      external_id = coalesce(w.external_id, r.external_id),
      activity_type = case when w.source = 'strong' then w.activity_type else coalesce(r.activity_type, w.activity_type) end,
      name = coalesce(r.name, w.name),
      duration_min = coalesce(r.duration_min, w.duration_min),
      distance_km = coalesce(r.distance_km, w.distance_km),
      active_kcal = coalesce(r.active_kcal, w.active_kcal),
      avg_hr = coalesce(r.avg_hr, w.avg_hr),
      min_hr = coalesce(r.min_hr, w.min_hr),
      max_hr = coalesce(r.max_hr, w.max_hr),
      avg_mets = coalesce(r.avg_mets, w.avg_mets),
      elevation_m = coalesce(r.elevation_m, w.elevation_m),
      indoor = coalesce(r.indoor, w.indoor),
      hr_zones = coalesce(r.hr_zones, w.hr_zones),
      metadata = w.metadata || coalesce(r.metadata, '{}'::jsonb)
    where w.id = v_id;
  end if;
  return v_id;
end;
$$;

create or replace function public.upsert_workouts(p_rows jsonb, p_user_id uuid default null)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_user uuid := private.resolve_user(p_user_id);
  v_row jsonb;
  n integer := 0;
begin
  for v_row in select jsonb_array_elements(coalesce(p_rows, '[]'::jsonb))
  loop
    perform private.merge_workout(v_user, v_row);
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- p_workouts: [{ "workout": {…workout row…}, "sets": [{ exercise, exercise_order, set_order, set_type,
--               weight_kg, reps, distance_km, seconds, rpe, notes }] }]
-- Sets of every imported workout are replaced, so re-importing the full Strong history is idempotent.
create or replace function public.import_strong(p_workouts jsonb, p_user_id uuid default null)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_user uuid := private.resolve_user(p_user_id);
  v_item jsonb;
  v_id uuid;
  v_start timestamptz;
  n_workouts integer := 0;
  n_sets integer := 0;
  n integer;
begin
  for v_item in select jsonb_array_elements(coalesce(p_workouts, '[]'::jsonb))
  loop
    v_id := private.merge_workout(v_user, v_item -> 'workout');
    select start_at into v_start from public.workouts where id = v_id;
    delete from public.strength_sets where workout_id = v_id;
    insert into public.strength_sets (
      user_id, workout_id, performed_at, exercise, exercise_order, set_order, set_type,
      weight_kg, reps, distance_km, seconds, rpe, notes
    )
    select v_user, v_id, v_start, s.exercise, s.exercise_order, s.set_order, coalesce(s.set_type, 'normal'),
           s.weight_kg, s.reps, s.distance_km, s.seconds, s.rpe, s.notes
    from jsonb_to_recordset(coalesce(v_item -> 'sets', '[]'::jsonb)) as s(
      exercise text, exercise_order smallint, set_order smallint, set_type text, weight_kg real, reps real,
      distance_km real, seconds real, rpe real, notes text
    )
    where s.exercise is not null;
    get diagnostics n = row_count;
    n_sets := n_sets + n;
    n_workouts := n_workouts + 1;
  end loop;
  return jsonb_build_object('workouts', n_workouts, 'sets', n_sets);
end;
$$;

-- Fills empty profile fields from data found in an Apple Health export (never overwrites).
create or replace function public.apply_profile_hints(
  p_birth_date date default null,
  p_sex text default null,
  p_height_cm numeric default null,
  p_user_id uuid default null
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_user uuid := private.resolve_user(p_user_id);
begin
  insert into public.profiles (id, birth_date, sex, height_cm)
  values (v_user, p_birth_date, p_sex, p_height_cm)
  on conflict (id) do update set
    birth_date = coalesce(public.profiles.birth_date, excluded.birth_date),
    sex = coalesce(public.profiles.sex, excluded.sex),
    height_cm = coalesce(public.profiles.height_cm, excluded.height_cm);
end;
$$;

-- Deletes the caller's health data. p_scope: 'all' or one of the table names.
create or replace function public.delete_my_data(p_scope text default 'all')
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'authentication required' using errcode = '42501';
  end if;
  if p_scope in ('all', 'daily_metrics') then delete from public.daily_metrics where user_id = v_user; end if;
  if p_scope in ('all', 'sleep_nights') then delete from public.sleep_nights where user_id = v_user; end if;
  if p_scope in ('all', 'activity_rings') then delete from public.activity_rings where user_id = v_user; end if;
  if p_scope in ('all', 'workouts') then delete from public.workouts where user_id = v_user; end if;
  if p_scope in ('all', 'strength_sets') then delete from public.strength_sets where user_id = v_user; end if;
  if p_scope in ('all', 'food_entries') then delete from public.food_entries where user_id = v_user; end if;
  if p_scope in ('all', 'journal_entries') then delete from public.journal_entries where user_id = v_user; end if;
  if p_scope in ('all', 'import_runs') then delete from public.import_runs where user_id = v_user; end if;
  if p_scope in ('all', 'ai_reports') then delete from public.ai_reports where user_id = v_user; end if;
end;
$$;

revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated, service_role;
revoke execute on all functions in schema private from public, anon;
grant execute on function private.resolve_user(uuid) to authenticated, service_role;
grant execute on function private.activity_family(text) to authenticated, service_role;
grant execute on function private.merge_workout(uuid, jsonb) to authenticated, service_role;
grant execute on function private.touch_updated_at() to authenticated, service_role;
