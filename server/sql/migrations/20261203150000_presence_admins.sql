-- Présence direction : l'onglet et la liste suivent le rôle administrateur,
-- plus le grade CODIR ni l'intitulé de poste.

drop policy if exists director_presence_select on public.director_presence;
drop policy if exists director_presence_insert on public.director_presence;
drop policy if exists director_presence_update on public.director_presence;
drop policy if exists director_presence_delete on public.director_presence;

create policy director_presence_select on public.director_presence
  for select using (public.humana_is_admin());

create policy director_presence_insert on public.director_presence
  for insert with check (public.humana_is_admin() and user_id = auth.uid());

create policy director_presence_update on public.director_presence
  for update using (public.humana_is_admin() and user_id = auth.uid())
  with check (public.humana_is_admin() and user_id = auth.uid());

create policy director_presence_delete on public.director_presence
  for delete using (public.humana_is_admin() and user_id = auth.uid());

create or replace view public.director_directory
with (security_invoker = false) as
select
  id,
  email,
  full_name,
  job_title,
  department,
  division_name,
  leave_grade,
  role
from public.profiles
where public.humana_is_admin()
  and role in ('admin', 'admin_auto', 'creator')
  and coalesce(employment_status, 'active') <> 'departed'
  and (left_at is null or left_at > current_date);

revoke all on public.director_directory from public;
grant select on public.director_directory to humana_app;
