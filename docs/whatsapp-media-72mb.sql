-- Lets the whatsapp-media storage bucket take files up to 72 MB (PDF documents for WhatsApp template headers).
-- Only changes this one bucket's size limit. Safe to run more than once.
update storage.buckets
set file_size_limit = 72 * 1024 * 1024
where id = 'whatsapp-media';

select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'whatsapp-media';
