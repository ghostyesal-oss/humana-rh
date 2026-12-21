-- Documents partagés : lecture selon la visibilité, écriture RH ou administration.

drop policy if exists hr_documents_select on public.hr_documents;
create policy hr_documents_select on public.hr_documents
  for select using (
    public.humana_is_hr()
    or public.humana_is_admin()
    or public.humana_can_read_visibility(visibility)
  );

drop policy if exists hr_documents_write on public.hr_documents;
create policy hr_documents_write on public.hr_documents
  for all using (
    public.humana_is_hr()
    or exists (
      select 1 from public.profiles
      where id = auth.uid() and role in ('admin', 'admin_auto')
    )
  )
  with check (
    public.humana_is_hr()
    or exists (
      select 1 from public.profiles
      where id = auth.uid() and role in ('admin', 'admin_auto')
    )
  );
