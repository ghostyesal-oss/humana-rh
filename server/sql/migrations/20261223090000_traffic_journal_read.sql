-- Le traffic manager voit l'onglet Journal (sessions de sa vacation).
-- Le tableau des modifications reste réservé à l'administration par l'API.

update public.profiles
set module_access = jsonb_set(
      module_access,
      '{journal}',
      '{"visible": true, "read": true, "write": false}'::jsonb,
      true
    ),
    updated_at = now()
where role = 'traffic'
  and module_access is not null
  and jsonb_typeof(module_access) = 'object'
  and not (
    coalesce(module_access -> 'journal' ->> 'visible', '') = 'true'
    and coalesce(module_access -> 'journal' ->> 'read', '') = 'true'
  );
