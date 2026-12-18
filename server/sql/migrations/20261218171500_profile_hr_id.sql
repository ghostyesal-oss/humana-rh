alter table public.profiles
  add column if not exists hr_id text;

create index if not exists profiles_hr_id_idx
  on public.profiles (hr_id)
  where hr_id is not null and btrim(hr_id) <> '';
