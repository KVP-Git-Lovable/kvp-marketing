-- Leads Management port (from bharath-sales-navigator). Run once in the Lovable Cloud SQL editor.
-- Additive only: no data is deleted or rewritten. Safe to run again.

-- 0) BEFORE running the rest, you can look at today's constraints (read-only):
--   select conrelid::regclass as table_name, conname, pg_get_constraintdef(oid)
--   from pg_constraint
--   where conrelid in ('public.journey_message_log'::regclass, 'public.journey_enrollments'::regclass)
--   order by 1, 2;

begin;

-- 1) Link a Meta custom audience to the List View it was built from (Campaigns card on View Lead).
alter table public.meta_custom_audiences
  add column if not exists source_list_view_id uuid references public.marketing_contact_list_views(id) on delete set null;
create index if not exists meta_custom_audiences_source_list_view_idx
  on public.meta_custom_audiences (source_list_view_id) where source_list_view_id is not null;

-- 2) Leads journeys log their sends against a lead; the column was missing.
alter table public.journey_message_log add column if not exists lead_id uuid;
create index if not exists journey_message_log_lead_idx
  on public.journey_message_log (journey_id, lead_id) where lead_id is not null;
-- Marketing and Leads journeys use their own enrollment tables (same fix as journey-message-log-marketing-fix.sql).
alter table public.journey_message_log drop constraint if exists journey_message_log_enrollment_id_fkey;

-- 3) Allow the Ad Response step to be logged.
alter table public.journey_message_log drop constraint if exists journey_message_log_channel_check;
alter table public.journey_message_log add constraint journey_message_log_channel_check
  check (channel in ('whatsapp','sms','email','meta_ad','ad_response'));
alter table public.journey_message_log drop constraint if exists journey_message_log_status_check;
alter table public.journey_message_log add constraint journey_message_log_status_check
  check (status in ('queued','sent','delivered','read','failed','rate_limited','submitted','not_submitted'));

-- 4) Let a retailer enrollment be marked excluded (the code already tries to; the check rejected it).
alter table public.journey_enrollments drop constraint if exists journey_enrollments_status_check;
alter table public.journey_enrollments add constraint journey_enrollments_status_check
  check (status in ('active','completed','exited','failed','excluded'));

-- 5) "Initial Interest" in the Leads Management Status filter: the chosen statuses, where
--    'initial_interest' means a New lead who has replied on WhatsApp since joining a journey.
create index if not exists whatsapp_messages_inbound_phone_idx
  on public.whatsapp_messages ((right(regexp_replace(from_number, '\D', '', 'g'), 10)), created_at)
  where direction = 'inbound';

create or replace function public.marketing_contacts_by_status(p_statuses text[])
returns setof public.marketing_contacts
language sql
stable
security invoker
set search_path = public
as $$
  select c.*
  from public.marketing_contacts c
  where c.status = any (p_statuses)
     or (
       'initial_interest' = any (p_statuses)
       and c.status = 'new'
       and length(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g')) >= 7
       and exists (
         select 1
         from public.marketing_journey_enrollments e
         join public.whatsapp_messages m
           on m.direction = 'inbound'
          and right(regexp_replace(m.from_number, '\D', '', 'g'), 10)
              = right(regexp_replace(c.phone, '\D', '', 'g'), 10)
          and m.created_at >= e.enrolled_at
         where e.contact_id = c.id
       )
     )
$$;
revoke all on function public.marketing_contacts_by_status(text[]) from public, anon;
grant execute on function public.marketing_contacts_by_status(text[]) to authenticated, service_role;

-- 6) A Meta Ad step with "Don't push contacts" is still linked to its ad set (for pause, budget and
--    spend) without owning an audience.
alter table public.journey_meta_ad_links alter column meta_custom_audience_row_id drop not null;

commit;

notify pgrst, 'reload schema';

-- Check: all four should be true.
select
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'meta_custom_audiences' and column_name = 'source_list_view_id') as audience_link,
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'journey_message_log' and column_name = 'lead_id') as lead_log_column,
  exists (select 1 from pg_constraint where conname = 'journey_message_log_channel_check' and pg_get_constraintdef(oid) like '%ad_response%') as ad_response_allowed,
  to_regprocedure('public.marketing_contacts_by_status(text[])') is not null as interest_filter;
