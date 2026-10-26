-- Self-experiments: a rule kept for a few weeks ("no coffee after 2 pm"), compared on the client
-- with the same number of days right before it.

create table public.experiments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  hypothesis text check (char_length(hypothesis) <= 500),
  template text,
  start_date date not null,
  end_date date not null,
  metrics text[] not null default '{}',
  -- Days the rule was broken: left out of the comparison
  skip_dates date[] not null default '{}',
  status text not null default 'active' check (status in ('active', 'finished', 'abandoned')),
  created_at timestamptz not null default now(),
  check (end_date >= start_date)
);

create index experiments_user_start_idx on public.experiments (user_id, start_date desc);

alter table public.experiments enable row level security;

create policy "own rows" on public.experiments
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

grant select, insert, update, delete on public.experiments to authenticated;
grant all on public.experiments to service_role;

-- "Delete all my data" now includes experiments.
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
  if p_scope in ('all', 'experiments') then delete from public.experiments where user_id = v_user; end if;
  if p_scope in ('all', 'import_runs') then delete from public.import_runs where user_id = v_user; end if;
  if p_scope in ('all', 'ai_reports') then delete from public.ai_reports where user_id = v_user; end if;
end;
$$;

revoke execute on function public.delete_my_data(text) from public, anon;
grant execute on function public.delete_my_data(text) to authenticated, service_role;
