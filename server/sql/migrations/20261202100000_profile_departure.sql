alter table public.profiles
  add column if not exists left_at date,
  add column if not exists left_reason text,
  add column if not exists employment_status text not null default 'active';

alter table public.profiles drop constraint if exists profiles_employment_status_check;
alter table public.profiles
  add constraint profiles_employment_status_check
  check (employment_status in ('active', 'leaving', 'departed'));
