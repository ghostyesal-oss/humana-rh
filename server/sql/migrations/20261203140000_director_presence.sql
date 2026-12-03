-- Présence direction : sur site ou télétravail, visible entre administrateurs uniquement.

create table if not exists public.director_presence (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  work_date date not null,
  presence_mode text not null,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint director_presence_mode_chk check (presence_mode in ('onsite', 'remote')),
  constraint director_presence_user_date unique (user_id, work_date)
);

create index if not exists director_presence_date_idx
  on public.director_presence (work_date);

alter table public.director_presence enable row level security;
alter table public.director_presence force row level security;

drop policy if exists director_presence_select on public.director_presence;
drop policy if exists director_presence_insert on public.director_presence;
drop policy if exists director_presence_update on public.director_presence;
drop policy if exists director_presence_delete on public.director_presence;

create policy director_presence_select on public.director_presence
  for select using (public.humana_is_admin());

create policy director_presence_insert on public.director_presence
  for insert with check (public.humana_is_admin() and user_id = auth.uid());

create policy director_presence_update on public.director_presence
  for update using (public.humana_is_admin() and user_id = auth.uid())
  with check (public.humana_is_admin() and user_id = auth.uid());

create policy director_presence_delete on public.director_presence
  for delete using (public.humana_is_admin() and user_id = auth.uid());

grant select, insert, update, delete on public.director_presence to humana_app;

-- Vue en security definer : un administrateur voit les autres administrateurs,
-- sans ouvrir le reste de l'annuaire. humana_is_admin() lit auth.uid().
create or replace view public.director_directory
with (security_invoker = false) as
select
  id,
  email,
  full_name,
  job_title,
  department,
  division_name,
  leave_grade,
  role
from public.profiles
where public.humana_is_admin()
  and role in ('admin', 'admin_auto', 'creator')
  and coalesce(employment_status, 'active') <> 'departed'
  and (left_at is null or left_at > current_date);

revoke all on public.director_directory from public;
grant select on public.director_directory to humana_app;
