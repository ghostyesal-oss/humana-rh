-- Hiérarchie : chaque compte peut lire, dans l'annuaire, sa fiche, son N+1, son N+2
-- et toute son équipe. La table profiles garde son périmètre actuel.
-- La vue est recréée au démarrage par ensureEmployeeDirectory, avec le même filtre.

create or replace function public.humana_hierarchy_ids()
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  with recursive chain(id, manager_id, depth) as (
    select p.id, p.manager_id, 0
    from public.profiles p
    where p.id = auth.uid()
    union all
    select p.id, p.manager_id, chain.depth + 1
    from public.profiles p
    join chain on p.id = chain.manager_id
    where chain.depth < 2
  )
  select coalesce(array_agg(distinct id), array[]::uuid[])
  from (
    select id from chain
    union
    select unnest(public.humana_team_ids())
  ) visible;
$$;

revoke all on function public.humana_hierarchy_ids() from public;
grant execute on function public.humana_hierarchy_ids() to public, humana_app;
