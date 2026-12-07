-- Read-only. Run after all parts.
-- 1) Should show 7204 imported leads (7203 Distributor, 1 Event).
select c.database_type, count(*) as imported_leads
from public.marketing_contacts c
where exists (select 1 from public.marketing_leads_activity_log a where a.contact_id = c.id and a.meta->>'source' = 'bharath_sales_navigator')
group by 1 order by 1;

-- 2) List Views that may now also include imported leads (they work by filters, so any matching lead is in them),
--    and the journeys that use each one. Their next publish or scheduled re-run will include matching imported leads.
select lv.name as list_view, lv.database_type, lv.filters,
       (select string_agg(j.name || ' (' || j.status || ')', ', ') from public.journeys j
         where j.deleted_at is null and j.filters->>'list_view_id' = lv.id::text) as journeys_using_it
from public.marketing_contact_list_views lv
where lv.database_type in ('distributor', 'event')
order by lv.database_type, lv.name;
