-- Distingue le retard d'arrivée et le retard de pause déjeuner.
-- Les revues déjà enregistrées restent au niveau de la journée (delay_kind = day).

alter table public.delay_reviews
  add column if not exists delay_kind text not null default 'day';

update public.delay_reviews
  set delay_kind = 'day'
  where delay_kind is null or delay_kind = '';

alter table public.delay_reviews
  drop constraint if exists delay_reviews_user_date;

alter table public.delay_reviews
  drop constraint if exists delay_reviews_kind_chk;

alter table public.delay_reviews
  add constraint delay_reviews_kind_chk
  check (delay_kind in ('start', 'lunch', 'day'));

create unique index if not exists delay_reviews_user_date_kind_uidx
  on public.delay_reviews (user_id, work_date, delay_kind);
