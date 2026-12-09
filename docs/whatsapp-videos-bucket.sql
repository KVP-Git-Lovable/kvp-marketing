-- Storage for the "WhatsApp Videos" section in WhatsApp Templates.
-- Creates the public whatsapp-videos bucket (MP4 only, at most 16 MB per file) and the policies the
-- section needs. Safe to run more than once; changes nothing else.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('whatsapp-videos', 'whatsapp-videos', true, 16 * 1024 * 1024, array['video/mp4'])
on conflict (id) do update
  set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Public can read whatsapp videos" on storage.objects;
create policy "Public can read whatsapp videos" on storage.objects for select
  using (bucket_id = 'whatsapp-videos');

drop policy if exists "Authenticated can upload whatsapp videos" on storage.objects;
create policy "Authenticated can upload whatsapp videos" on storage.objects for insert to authenticated
  with check (bucket_id = 'whatsapp-videos');

drop policy if exists "Authenticated can update whatsapp videos" on storage.objects;
create policy "Authenticated can update whatsapp videos" on storage.objects for update to authenticated
  using (bucket_id = 'whatsapp-videos');

drop policy if exists "Authenticated can delete whatsapp videos" on storage.objects;
create policy "Authenticated can delete whatsapp videos" on storage.objects for delete to authenticated
  using (bucket_id = 'whatsapp-videos');

select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'whatsapp-videos';
