alter table public.profiles
  add column if not exists division_name text,
  add column if not exists subdivision_name text,
  add column if not exists job_family text,
  add column if not exists job_profile text,
  add column if not exists gender text;
