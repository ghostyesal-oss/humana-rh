-- Présence direction : la case Visibilité du compte masque aussi l'accès.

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
            case
              when me.module_access -> 'presence' ? 'visible'
                then lower(coalesce(me.module_access #>> '{presence,visible}', '')) = 'true'
              else true
            end
          )
          and (
            lower(coalesce(me.module_access #>> '{presence,read}', '')) = 'true'
            or lower(coalesce(me.module_access #>> '{presence,write}', '')) = 'true'
          )
        )
        or (
          me.module_access is not null
          and not coalesce(me.module_access ? 'presence', false)
          and (
            me.role in ('admin', 'admin_auto', 'creator')
            or public.humana_has_direction_job(me.job_title)
          )
        )
        or (
          me.module_access is null
          and (
            public.humana_has_direction_job(me.job_title)
            or case
              when me.role in ('admin', 'admin_auto', 'creator', 'rh', 'assistant_rh')
                then coalesce(nav.value #>> '{presence,admin}', 'true') is distinct from 'false'
              when me.role in ('manager', 'traffic')
                or exists (select 1 from public.profiles report where report.manager_id = me.id)
                then coalesce(nav.value #>> '{presence,manager}', 'false') = 'true'
              else coalesce(nav.value #>> '{presence,employee}', 'false') = 'true'
            end
          )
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
          and (
            case
              when me.module_access -> 'presence' ? 'visible'
                then lower(coalesce(me.module_access #>> '{presence,visible}', '')) = 'true'
              else true
            end
          )
          and lower(coalesce(me.module_access #>> '{presence,write}', '')) = 'true'
        )
        or (
          me.module_access is not null
          and not coalesce(me.module_access ? 'presence', false)
          and (
            me.role in ('admin', 'admin_auto', 'creator')
            or public.humana_has_direction_job(me.job_title)
          )
        )
        or (
          me.module_access is null
          and public.humana_has_direction_job(me.job_title)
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
