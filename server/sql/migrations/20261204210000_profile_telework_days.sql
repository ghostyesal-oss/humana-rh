alter table public.profiles
  add column if not exists telework_days smallint;

do $$
begin
  alter table public.profiles
    add constraint profiles_telework_days_check
    check (telework_days is null or telework_days between 0 and 3);
exception
  when duplicate_object then null;
end $$;
