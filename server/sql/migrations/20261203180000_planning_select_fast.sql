-- planning_entries_select appelait humana_in_team() sur chaque ligne.
-- Pour un planning de plusieurs milliers de lignes, ça saturait Postgres
-- (environ 5 s) et le chargement de l'application dépassait 12 s.
-- Même droits : administrateur, sa propre ligne, ou un collaborateur direct.

drop policy if exists planning_entries_select on public.planning_entries;

create policy planning_entries_select on public.planning_entries
  for select using (
    (select public.humana_is_admin())
    or user_id = auth.uid()
    or exists (
      select 1 from public.profiles report
      where report.id = planning_entries.user_id
        and report.manager_id = auth.uid()
    )
  );
