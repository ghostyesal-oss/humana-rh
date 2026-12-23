-- Manager saisi à la main dans Daylyx : la récupération SFTP (EMP / MNG) ne le remplace plus.
-- Les écritures utilisateur passent par withUser (request.jwt.claim.sub renseigné) ;
-- les imports SFTP passent par le pool admin, sans claim, et ne verrouillent donc rien.

alter table public.profiles
  add column if not exists manager_locked boolean not null default false;

create or replace function public.humana_lock_manual_manager()
returns trigger
language plpgsql
as $$
begin
  if new.manager_id is distinct from old.manager_id
     and coalesce(current_setting('request.jwt.claim.sub', true), '') <> '' then
    new.manager_locked := true;
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_lock_manual_manager on public.profiles;
create trigger profiles_lock_manual_manager
  before update of manager_id on public.profiles
  for each row execute function public.humana_lock_manual_manager();

update public.profiles p
set manager_locked = true
where not p.manager_locked
  and exists (
    select 1
    from public.audit_log a
    where a.action = 'account.update'
      and a.target_table = 'profiles'
      and a.target_id = p.id
      and a.meta -> 'fields' ? 'Manager'
  );
