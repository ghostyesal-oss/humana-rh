-- Le plan des places est lisible par les collaborateurs connectés.
-- L'écriture reste réservée aux administrateurs.

drop policy if exists app_settings_select on public.app_settings;
create policy app_settings_select on public.app_settings
  for select using (
    public.humana_is_admin()
    or key in ('nav_visibility', 'company_timezone', 'gta_shifts', 'plateau_plan')
  );
