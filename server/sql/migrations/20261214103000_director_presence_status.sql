-- Présence direction : cinq statuts, destination de déplacement, historique.

alter table public.director_presence
  add column if not exists destination text not null default '';

alter table public.director_presence
  drop constraint if exists director_presence_mode_chk;

alter table public.director_presence
  add constraint director_presence_mode_chk
  check (presence_mode in ('onsite', 'remote', 'leave', 'absent', 'travel'));

create table if not exists public.director_presence_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  work_date date not null,
  previous_mode text not null default '',
  next_mode text not null default '',
  previous_destination text not null default '',
  next_destination text not null default '',
  changed_by uuid references public.profiles(id) on delete set null,
  changed_at timestamptz not null default now()
);

create index if not exists director_presence_log_user_idx
  on public.director_presence_log (user_id, changed_at desc);

alter table public.director_presence_log enable row level security;
alter table public.director_presence_log force row level security;

drop policy if exists director_presence_log_select on public.director_presence_log;

create policy director_presence_log_select on public.director_presence_log
  for select using (public.humana_can_read_presence());

grant select on public.director_presence_log to humana_app;
