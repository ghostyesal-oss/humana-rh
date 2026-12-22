alter table public.salary_advance_requests
  add column if not exists requested_amount numeric(12, 2),
  add column if not exists review_comment text,
  add column if not exists reviewed_by uuid,
  add column if not exists reviewed_at timestamptz;

update public.salary_advance_requests
   set requested_amount = amount
 where requested_amount is null;
