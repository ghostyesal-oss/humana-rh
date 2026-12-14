alter table public.profiles
  add column if not exists record_modified_at date,
  add column if not exists treatment_name text,
  add column if not exists org_unit_name text,
  add column if not exists employee_age integer,
  add column if not exists cin_expires_at date,
  add column if not exists product_line text,
  add column if not exists salary numeric,
  add column if not exists remuneration_base text,
  add column if not exists remuneration_base_name text;
