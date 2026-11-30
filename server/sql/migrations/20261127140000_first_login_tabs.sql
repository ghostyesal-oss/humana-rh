-- Première connexion : Accueil et Pointeuse seulement, jusqu'à ce qu'un
-- administrateur ou un créateur attribue un rôle. Les comptes déjà présents
-- restent ouverts (défaut true).

alter table public.profiles
  add column if not exists tabs_unlocked boolean not null default true;

drop view if exists public.profiles_directory;
create view public.profiles_directory
with (security_invoker = true) as
select id, email, full_name, job_title, department, role, manager_id,
       matricule, shift_code, hired_at, leave_grade, holiday_calendar,
       tabs_unlocked
from public.profiles;

grant select on public.profiles_directory to humana_app;
revoke insert, update, delete on public.profiles_directory from humana_app;
