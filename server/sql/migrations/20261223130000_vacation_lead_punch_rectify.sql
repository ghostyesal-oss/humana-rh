-- Le traffic manager et le resource manager rectifient les pointages et les retards
-- des collaborateurs de leur vacation (planning), même sans lien hiérarchique.

create or replace function public.humana_reviews_punches(target uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.humana_manages(target)
    or (
      auth.uid() is not null
      and target is not null
      and target is distinct from auth.uid()
      and public.humana_same_vacation(target)
    );
$$;

revoke all on function public.humana_reviews_punches(uuid) from public;
grant execute on function public.humana_reviews_punches(uuid) to humana_app;

drop policy if exists time_punches_insert on public.time_punches;
create policy time_punches_insert on public.time_punches
  for insert with check (user_id = auth.uid() or public.humana_reviews_punches(user_id));

drop policy if exists time_punches_update on public.time_punches;
create policy time_punches_update on public.time_punches
  for update using (public.humana_reviews_punches(user_id))
  with check (public.humana_reviews_punches(user_id));

drop policy if exists punch_corrections_select on public.punch_corrections;
create policy punch_corrections_select on public.punch_corrections
  for select using (
    (
      public.humana_in_team(user_id)
      or public.humana_same_vacation(user_id)
    )
    and (
      user_id = auth.uid()
      or public.humana_can_read_module('team-punches')
      or public.humana_can_read_module('planning')
    )
  );

drop policy if exists punch_corrections_insert on public.punch_corrections;
create policy punch_corrections_insert on public.punch_corrections
  for insert with check (
    (user_id = auth.uid() and public.humana_is_pending(status))
    or public.humana_reviews_punches(user_id)
  );

drop policy if exists punch_corrections_update on public.punch_corrections;
create policy punch_corrections_update on public.punch_corrections
  for update
  using (
    public.humana_is_admin()
    or public.humana_reviews_punches(user_id)
    or (user_id = auth.uid() and public.humana_is_pending(status))
  )
  with check (
    public.humana_is_admin()
    or public.humana_reviews_punches(user_id)
    or (user_id = auth.uid() and public.humana_is_pending(status))
  );

drop policy if exists delay_reviews_select on public.delay_reviews;
create policy delay_reviews_select on public.delay_reviews
  for select using (
    (
      public.humana_in_team(user_id)
      or public.humana_same_vacation(user_id)
    )
    and (
      public.humana_can_read_module('team-punches')
      or public.humana_can_read_module('planning')
      or public.humana_can_read_module('global')
      or public.humana_can_read_module('reports')
    )
  );

drop policy if exists delay_reviews_insert on public.delay_reviews;
create policy delay_reviews_insert on public.delay_reviews
  for insert with check (public.humana_reviews_punches(user_id));

drop policy if exists delay_reviews_update on public.delay_reviews;
create policy delay_reviews_update on public.delay_reviews
  for update using (public.humana_reviews_punches(user_id))
  with check (public.humana_reviews_punches(user_id));
