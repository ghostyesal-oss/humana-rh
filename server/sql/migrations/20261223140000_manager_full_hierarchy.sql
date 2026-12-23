-- Un manager voit toute sa hiérarchie (N-1, N-2, N-3…), pas seulement ses collaborateurs directs.
-- Les validations restent au manager direct (humana_manages inchangée).

create index if not exists profiles_manager_id_idx on public.profiles (manager_id);

-- Remonte la chaîne des managers du collaborateur (15 niveaux max, protège des boucles).
create or replace function public.humana_is_above(target uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  with recursive chain(manager_id, depth) as (
    select p.manager_id, 1
    from public.profiles p
    where p.id = target
    union all
    select p.manager_id, chain.depth + 1
    from public.profiles p
    join chain on p.id = chain.manager_id
    where chain.depth < 15
  )
  select auth.uid() is not null
    and target is not null
    and target is distinct from auth.uid()
    and exists (select 1 from chain where chain.manager_id = auth.uid());
$$;

-- Toute la descendance de l'utilisateur connecté, calculée une fois par requête.
create or replace function public.humana_team_ids()
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  with recursive team(id, depth) as (
    select p.id, 1
    from public.profiles p
    where p.manager_id = auth.uid()
    union
    select p.id, team.depth + 1
    from public.profiles p
    join team on p.manager_id = team.id
    where team.depth < 15
  )
  select coalesce(array_agg(distinct id), array[]::uuid[]) from team;
$$;

create or replace function public.humana_in_team(target uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select target = auth.uid()
    or public.humana_manages(target)
    or public.humana_is_above(target);
$$;

revoke all on function public.humana_is_above(uuid) from public;
grant execute on function public.humana_is_above(uuid) to public, humana_app;
revoke all on function public.humana_team_ids() from public;
grant execute on function public.humana_team_ids() to public, humana_app;
grant execute on function public.humana_in_team(uuid) to public, humana_app;

drop policy if exists time_punches_select on public.time_punches;
create policy time_punches_select on public.time_punches
  for select using (
    (
      user_id = auth.uid()
      or (select public.humana_is_admin())
      or ((select public.humana_is_hr()) and user_id is distinct from auth.uid())
      or user_id = any ((select public.humana_team_ids())::uuid[])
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
