alter table public.salary_advance_requests
  add column if not exists advance_kind text;

alter table public.salary_advance_requests
  drop constraint if exists salary_advance_requests_kind_chk;

alter table public.salary_advance_requests
  add constraint salary_advance_requests_kind_chk
  check (advance_kind is null or advance_kind in ('normale', 'exceptionnelle'));
