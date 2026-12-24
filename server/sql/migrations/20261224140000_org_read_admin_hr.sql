-- Admin et RH voient le planning, les congés et les retards de l'organisation.
-- La vue profiles_directory est aussi élargie au démarrage de l'API (ensureEmployeeDirectory).

drop policy if exists planning_entries_select on public.planning_entries;
create policy planning_entries_select on public.planning_entries
  for select using (
    (
      (select public.humana_is_admin())
      or (select public.humana_is_hr())
      or user_id = auth.uid()
      or user_id = any ((select public.humana_team_ids())::uuid[])
      or public.humana_same_vacation(user_id)
    )
    and (
      user_id = auth.uid()
      or public.humana_can_read_module('planning')
      or public.humana_can_read_module('global')
      or public.humana_can_read_module('reports')
      or public.humana_can_read_module('team-punches')
    )
  );

drop policy if exists leave_requests_select on public.leave_requests;
create policy leave_requests_select on public.leave_requests
  for select using (
    (
      (select public.humana_is_admin())
      or (select public.humana_is_hr())
      or public.humana_in_team(user_id)
      or public.humana_same_vacation(user_id)
    )
    and public.humana_can_read_module('leave')
  );

drop policy if exists delay_reviews_select on public.delay_reviews;
create policy delay_reviews_select on public.delay_reviews
  for select using (
    (
      (select public.humana_is_admin())
      or (select public.humana_is_hr())
      or public.humana_in_team(user_id)
      or public.humana_same_vacation(user_id)
    )
    and (
      public.humana_can_read_module('team-punches')
      or public.humana_can_read_module('planning')
      or public.humana_can_read_module('global')
      or public.humana_can_read_module('reports')
    )
  );
