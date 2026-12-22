-- Un manager, un traffic manager ou un resource manager peut couvrir
-- plusieurs vacations, par exemple CS et CES.

alter table public.profiles
  add column if not exists vacation_codes text[];

alter table public.pending_invites
  add column if not exists vacation_codes text[];

create or replace function public.humana_vacation_dept(shift_code text, department text, job_title text)
returns text
language plpgsql
immutable
as $$
declare
  code text := lower(coalesce(shift_code, ''));
  blob text := lower(coalesce(department, '') || ' ' || coalesce(job_title, ''));
begin
  if code in ('rnd', 'ces', 'cs', 'adm') then
    return code;
  end if;
  if blob like '%r&d%' or blob like '%r et d%' or blob ~ '(recherche|\yrnd\y|\yrd\y)' then
    return 'rnd';
  end if;
  if blob ~ '\yces\y' then
    return 'ces';
  end if;
  if blob like '%administration%' or blob like '%administratif%' or blob like '%ressources humaines%' or blob ~ '\yrh\y' then
    return 'adm';
  end if;
  return 'cs';
end;
$$;

create or replace function public.humana_profile_vacation_codes(
  codes text[],
  shift_code text,
  department text,
  job_title text
)
returns text[]
language sql
immutable
as $$
  select case
    when codes is not null and cardinality(codes) > 0 then (
      select coalesce(array_agg(distinct lower(item)), array[]::text[])
      from unnest(codes) as item
      where lower(item) in ('cs', 'ces', 'rnd', 'adm')
    )
    else array[public.humana_vacation_dept(shift_code, department, job_title)]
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
      and (
        me.role = 'traffic'
        or (
          lower(coalesce(me.job_title, '') || ' ' || coalesce(me.job_profile, '') || ' ' || coalesce(me.job_family, ''))
            ~ '(resource|ressource)'
          and lower(coalesce(me.job_title, '') || ' ' || coalesce(me.job_profile, '') || ' ' || coalesce(me.job_family, ''))
            ~ '(manager|responsable)'
        )
      )
      and public.humana_vacation_dept(other.shift_code, other.department, other.job_title)
        = any (public.humana_profile_vacation_codes(me.vacation_codes, me.shift_code, me.department, me.job_title))
  );
$$;

revoke all on function public.humana_profile_vacation_codes(text[], text, text, text) from public;
grant execute on function public.humana_profile_vacation_codes(text[], text, text, text) to humana_app;
grant execute on function public.humana_profile_vacation_codes(text[], text, text, text) to authenticated;

create or replace function public.humana_guard_profile_hr_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if session_user in ('humana', 'postgres') then
    return new;
  end if;
  if public.humana_is_admin() then
    return new;
  end if;
  if new.id is distinct from auth.uid() then
    raise exception 'Modification du profil d''un autre collaborateur refusée.';
  end if;
  if new.manager_id is distinct from old.manager_id
     or new.job_title is distinct from old.job_title
     or new.department is distinct from old.department
     or new.matricule is distinct from old.matricule
     or new.shift_code is distinct from old.shift_code
     or new.vacation_codes is distinct from old.vacation_codes
     or new.hired_at is distinct from old.hired_at
     or new.leave_grade is distinct from old.leave_grade
     or new.leave_balance_cp is distinct from old.leave_balance_cp
     or new.leave_balance_rtt is distinct from old.leave_balance_rtt
     or new.leave_balance_recup is distinct from old.leave_balance_recup
  then
    raise exception 'Modification RH du profil refusée.';
  end if;
  return new;
end;
$$;
