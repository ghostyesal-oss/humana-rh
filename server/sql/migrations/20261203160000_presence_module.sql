-- Présence direction suit les mêmes réglages que les autres onglets :
-- visibilité par profil dans le studio créateur, lecture et écriture par personne.

create or replace function public.humana_can_read_presence()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles me
    left join public.app_settings nav on nav.key = 'nav_visibility'
    where me.id = auth.uid()
      and (
        (
          me.module_access ? 'presence'
          and (
            lower(coalesce(me.module_access #>> '{presence,read}', '')) = 'true'
            or lower(coalesce(me.module_access #>> '{presence,write}', '')) = 'true'
          )
        )
        or (
          me.module_access is not null
          and not coalesce(me.module_access ? 'presence', false)
          and me.role in ('admin', 'admin_auto', 'creator')
        )
        or (
          me.module_access is null
          and case
            when me.role in ('admin', 'admin_auto', 'creator', 'rh', 'assistant_rh')
              then coalesce(nav.value #>> '{presence,admin}', 'true') is distinct from 'false'
            when me.role in ('manager', 'traffic')
              or exists (select 1 from public.profiles report where report.manager_id = me.id)
              then coalesce(nav.value #>> '{presence,manager}', 'false') = 'true'
            else coalesce(nav.value #>> '{presence,employee}', 'false') = 'true'
          end
        )
      )
  );
$$;

create or replace function public.humana_can_write_presence()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles me
    where me.id = auth.uid()
      and (
        (
          me.module_access ? 'presence'
          and lower(coalesce(me.module_access #>> '{presence,write}', '')) = 'true'
        )
        or (
          me.module_access is not null
          and not coalesce(me.module_access ? 'presence', false)
          and me.role in ('admin', 'admin_auto', 'creator')
        )
        or (
          me.module_access is null
          and me.role in ('admin', 'admin_auto', 'creator')
          and exists (
            select 1
            from public.app_settings nav
            where nav.key = 'nav_visibility'
              and coalesce(nav.value #>> '{presence,admin}', 'true') is distinct from 'false'
          )
        )
        or (
          me.module_access is null
          and me.role in ('admin', 'admin_auto', 'creator')
          and not exists (select 1 from public.app_settings where key = 'nav_visibility')
        )
      )
  );
$$;

revoke all on function public.humana_can_read_presence() from public;
revoke all on function public.humana_can_write_presence() from public;
grant execute on function public.humana_can_read_presence() to public, authenticated, humana_app;
grant execute on function public.humana_can_write_presence() to public, authenticated, humana_app;

drop policy if exists director_presence_select on public.director_presence;
drop policy if exists director_presence_insert on public.director_presence;
drop policy if exists director_presence_update on public.director_presence;
drop policy if exists director_presence_delete on public.director_presence;

create policy director_presence_select on public.director_presence
  for select using (public.humana_can_read_presence());

create policy director_presence_insert on public.director_presence
  for insert with check (public.humana_can_write_presence() and user_id = auth.uid());

create policy director_presence_update on public.director_presence
  for update using (public.humana_can_write_presence() and user_id = auth.uid())
  with check (public.humana_can_write_presence() and user_id = auth.uid());

create policy director_presence_delete on public.director_presence
  for delete using (public.humana_can_write_presence() and user_id = auth.uid());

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
where public.humana_can_read_presence()
  and role in ('admin', 'admin_auto', 'creator')
  and coalesce(employment_status, 'active') <> 'departed'
  and (left_at is null or left_at > current_date);

revoke all on public.director_directory from public;
grant select on public.director_directory to humana_app;
