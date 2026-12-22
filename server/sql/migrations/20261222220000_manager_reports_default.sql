-- Sans droits enregistrés, Rapports EDS reste réservé à l'admin et à la RH.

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
    if mod = 'reports' then
      return rec.role in ('admin', 'admin_auto', 'rh', 'assistant_rh');
    end if;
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
