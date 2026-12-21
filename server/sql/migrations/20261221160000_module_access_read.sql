-- Visibilité / Lecture du compte : la RLS refuse aussi la lecture des données.

create or replace function public.humana_can_read_module(mod text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  rec record;
  item jsonb;
  write_ok boolean;
  read_ok boolean;
  visible_ok boolean;
begin
  if auth.uid() is null or coalesce(mod, '') = '' then
    return false;
  end if;
  if mod in ('home', 'pointeuse') then
    return true;
  end if;
  select role, module_access, tabs_unlocked
    into rec
  from public.profiles
  where id = auth.uid();
  if not found then
    return false;
  end if;
  if rec.role = 'creator' then
    return true;
  end if;
  if rec.tabs_unlocked is false and rec.role not in ('admin', 'admin_auto', 'creator') then
    return false;
  end if;
  if rec.module_access is null then
    return true;
  end if;
  item := coalesce(rec.module_access -> mod, '{}'::jsonb);
  write_ok := lower(coalesce(item ->> 'write', '')) = 'true';
  read_ok := write_ok or lower(coalesce(item ->> 'read', '')) = 'true';
  if item ? 'visible' then
    visible_ok := lower(coalesce(item ->> 'visible', '')) = 'true';
  else
    visible_ok := read_ok;
  end if;
  return visible_ok and read_ok;
end;
$$;

revoke all on function public.humana_can_read_module(text) from public;
grant execute on function public.humana_can_read_module(text) to public, authenticated, humana_app;

drop policy if exists leave_requests_select on public.leave_requests;
create policy leave_requests_select on public.leave_requests
  for select using (
    (
      public.humana_in_team(user_id)
      or public.humana_same_vacation(user_id)
    )
    and public.humana_can_read_module('leave')
  );

drop policy if exists attestation_requests_select on public.attestation_requests;
create policy attestation_requests_select on public.attestation_requests
  for select using (
    public.humana_in_team(user_id)
    and public.humana_can_read_module('attestations')
  );

drop policy if exists salary_advance_requests_select on public.salary_advance_requests;
create policy salary_advance_requests_select on public.salary_advance_requests
  for select using (
    public.humana_in_team(user_id)
    and public.humana_can_read_module('attestations')
  );

drop policy if exists punch_corrections_select on public.punch_corrections;
create policy punch_corrections_select on public.punch_corrections
  for select using (
    public.humana_in_team(user_id)
    and (
      user_id = auth.uid()
      or public.humana_can_read_module('team-punches')
    )
  );

drop policy if exists overtime_requests_select on public.overtime_requests;
create policy overtime_requests_select on public.overtime_requests
  for select using (
    public.humana_in_team(user_id)
    and (
      user_id = auth.uid()
      or public.humana_can_read_module('team-punches')
    )
  );

drop policy if exists activity_entries_select on public.activity_entries;
create policy activity_entries_select on public.activity_entries
  for select using (
    public.humana_in_team(user_id)
    and (
      user_id = auth.uid()
      or public.humana_can_read_module('team-punches')
    )
  );

drop policy if exists time_punches_select on public.time_punches;
create policy time_punches_select on public.time_punches
  for select using (
    (
      public.humana_in_team(user_id)
      or public.humana_same_vacation(user_id)
    )
    and (
      user_id = auth.uid()
      or public.humana_can_read_module('team-punches')
      or public.humana_can_read_module('planning')
      or public.humana_can_read_module('global')
      or public.humana_can_read_module('journal')
      or public.humana_can_read_module('reports')
    )
  );

drop policy if exists planning_entries_select on public.planning_entries;
create policy planning_entries_select on public.planning_entries
  for select using (
    (
      (select public.humana_is_admin())
      or user_id = auth.uid()
      or exists (
        select 1 from public.profiles report
        where report.id = planning_entries.user_id
          and report.manager_id = auth.uid()
      )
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

drop policy if exists delay_reviews_select on public.delay_reviews;
create policy delay_reviews_select on public.delay_reviews
  for select using (
    public.humana_in_team(user_id)
    and (
      public.humana_can_read_module('team-punches')
      or public.humana_can_read_module('planning')
      or public.humana_can_read_module('global')
      or public.humana_can_read_module('reports')
    )
  );

drop policy if exists hr_documents_select on public.hr_documents;
create policy hr_documents_select on public.hr_documents
  for select using (
    public.humana_can_read_module('documents')
    and (
      public.humana_is_hr()
      or public.humana_is_admin()
      or public.humana_can_read_visibility(visibility)
    )
  );

drop policy if exists company_events_select on public.company_events;
create policy company_events_select on public.company_events
  for select using (
    public.humana_can_read_module('events')
    and public.humana_can_read_visibility(visibility)
  );

drop policy if exists pending_invites_admin on public.pending_invites;
create policy pending_invites_admin on public.pending_invites
  for all using (
    public.humana_is_admin()
    and public.humana_can_read_module('admin')
  )
  with check (
    public.humana_is_admin()
    and public.humana_can_read_module('admin')
  );

drop policy if exists audit_log_select on public.audit_log;
create policy audit_log_select on public.audit_log
  for select using (
    public.humana_is_admin()
    and public.humana_can_read_module('journal')
  );
