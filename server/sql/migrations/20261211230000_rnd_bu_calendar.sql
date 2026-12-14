-- Calendrier R&D (BU Entreprise / Retail) : lecture pour les comptes connectés,
-- écriture pour le RH, l'administrateur, le créateur, le traffic manager
-- et le resource manager.

create or replace function public.humana_can_edit_rnd_calendar()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where id = auth.uid()
      and (
        role in ('admin', 'admin_auto', 'creator', 'rh', 'assistant_rh', 'traffic')
        or (
          lower(coalesce(job_title, '') || ' ' || coalesce(job_profile, '') || ' ' || coalesce(job_family, ''))
            ~ '(resource|ressource)'
          and lower(coalesce(job_title, '') || ' ' || coalesce(job_profile, '') || ' ' || coalesce(job_family, ''))
            ~ '(manager|responsable)'
        )
      )
  );
$$;

revoke all on function public.humana_can_edit_rnd_calendar() from public;
grant execute on function public.humana_can_edit_rnd_calendar() to humana_app;
grant execute on function public.humana_can_edit_rnd_calendar() to authenticated;

drop policy if exists app_settings_select on public.app_settings;
create policy app_settings_select on public.app_settings
  for select using (
    public.humana_is_admin()
    or key in ('nav_visibility', 'company_timezone', 'gta_shifts', 'plateau_plan', 'rnd_bu_calendar')
  );

drop policy if exists app_settings_rnd_calendar on public.app_settings;
create policy app_settings_rnd_calendar on public.app_settings
  for all
  using (
    key = 'rnd_bu_calendar'
    and public.humana_can_edit_rnd_calendar()
  )
  with check (
    key = 'rnd_bu_calendar'
    and public.humana_can_edit_rnd_calendar()
  );
