-- Private bucket for driver documents (license, insurance, registration, photo).
-- Drivers may upload and read only inside their own folder: <user id>/<file>.
-- Guarded so the plain-Postgres test stub (which has no storage schema) still passes.
do $$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    raise notice 'storage schema not present; skipping driver-docs bucket';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('driver-docs', 'driver-docs', false, 10485760, array['image/jpeg', 'image/png', 'image/heic', 'application/pdf'])
  on conflict (id) do nothing;

  execute $p$create policy "drivers upload own docs" on storage.objects for insert to authenticated
    with check (bucket_id = 'driver-docs' and (storage.foldername(name))[1] = auth.uid()::text)$p$;
  execute $p$create policy "drivers read own docs" on storage.objects for select to authenticated
    using (bucket_id = 'driver-docs' and (storage.foldername(name))[1] = auth.uid()::text)$p$;
end $$;
