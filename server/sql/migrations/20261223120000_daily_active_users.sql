-- Comptes vus authentifiés dans la journée (une ligne par compte et par jour).
-- Lu par /api/connected-users pour le total du jour ; aucune policy : invisible pour humana_app.

create table if not exists public.daily_active_users (
  day date not null,
  user_id uuid not null,
  first_seen_at timestamptz not null default now(),
  primary key (day, user_id)
);

alter table public.daily_active_users enable row level security;
