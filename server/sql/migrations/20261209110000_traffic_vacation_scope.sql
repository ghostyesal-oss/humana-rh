-- Un traffic manager voit et planifie les personnes de sa vacation
-- (R&D, CS ou CES), pas seulement ses collaborateurs directs.

create or replace function public.humana_vacation_dept(shift_code text, department text, job_title text)
returns text
language plpgsql
immutable
as $$
declare
  code text := lower(coalesce(shift_code, ''));
  blob text := lower(coalesce(department, '') || ' ' || coalesce(job_title, ''));
begin
  if code in ('rnd', 'ces', 'cs') then
    return code;
  end if;
  if blob like '%r&d%' or blob like '%r et d%' or blob ~ '(recherche|\yrnd\y|\yrd\y)' then
    return 'rnd';
  end if;
  if blob ~ '\yces\y' then
    return 'ces';
  end if;
  return 'cs';
end;
$$;

create or replace function public.humana_same_vacation(target uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles me
    join public.profiles other on other.id = target
    where me.id = auth.uid()
      and me.role = 'traffic'
      and public.humana_vacation_dept(me.shift_code, me.department, me.job_title)
        = public.humana_vacation_dept(other.shift_code, other.department, other.job_title)
  );
$$;

revoke all on function public.humana_vacation_dept(text, text, text) from public;
grant execute on function public.humana_vacation_dept(text, text, text) to humana_app;

revoke all on function public.humana_same_vacation(uuid) from public;
grant execute on function public.humana_same_vacation(uuid) to humana_app;

drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select using (
    public.humana_in_team(id)
    or public.humana_same_vacation(id)
  );

drop policy if exists time_punches_select on public.time_punches;
create policy time_punches_select on public.time_punches
  for select using (
    public.humana_in_team(user_id)
    or public.humana_same_vacation(user_id)
  );

drop policy if exists leave_requests_select on public.leave_requests;
create policy leave_requests_select on public.leave_requests
  for select using (
    public.humana_in_team(user_id)
    or public.humana_same_vacation(user_id)
  );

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
    or public.humana_same_vacation(user_id)
  );

drop policy if exists planning_entries_insert on public.planning_entries;
create policy planning_entries_insert on public.planning_entries
  for insert with check (
    (
      public.humana_in_team(user_id)
      and exists (
        select 1 from public.profiles p
        where p.id = auth.uid() and p.role in ('admin', 'creator', 'manager', 'rh')
      )
    )
    or (
      public.humana_same_vacation(user_id)
      and exists (
        select 1 from public.profiles p
        where p.id = auth.uid() and p.role = 'traffic'
      )
    )
  );

drop policy if exists planning_entries_update on public.planning_entries;
create policy planning_entries_update on public.planning_entries
  for update using (
    (
      public.humana_in_team(user_id)
      and exists (
        select 1 from public.profiles p
        where p.id = auth.uid() and p.role in ('admin', 'creator', 'manager', 'rh')
      )
    )
    or (
      public.humana_same_vacation(user_id)
      and exists (
        select 1 from public.profiles p
        where p.id = auth.uid() and p.role = 'traffic'
      )
    )
  )
  with check (
    (
      public.humana_in_team(user_id)
      and exists (
        select 1 from public.profiles p
        where p.id = auth.uid() and p.role in ('admin', 'creator', 'manager', 'rh')
      )
    )
    or (
      public.humana_same_vacation(user_id)
      and exists (
        select 1 from public.profiles p
        where p.id = auth.uid() and p.role = 'traffic'
      )
    )
  );

drop policy if exists planning_entries_delete on public.planning_entries;
create policy planning_entries_delete on public.planning_entries
  for delete using (
    (
      public.humana_in_team(user_id)
      and exists (
        select 1 from public.profiles p
        where p.id = auth.uid() and p.role in ('admin', 'creator', 'manager', 'rh')
      )
    )
    or (
      public.humana_same_vacation(user_id)
      and exists (
        select 1 from public.profiles p
        where p.id = auth.uid() and p.role = 'traffic'
      )
    )
  );
