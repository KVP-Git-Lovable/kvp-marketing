-- Read-only. Run BEFORE deploying the journey functions.
-- Lists journeys with a Meta Ad step wired straight from Entry beside another step. After the deploy every
-- contact already enrolled in an ACTIVE one of these is added to that ad's audience, and if the Meta Ad
-- line was drawn first, newly enrolled contacts also start receiving the message path.
with j as (
  select id, name, status,
         coalesce(canvas_data->'nodes', '[]'::jsonb) as nodes,
         coalesce(canvas_data->'edges', '[]'::jsonb) as edges
  from public.journeys
  where deleted_at is null and status in ('active', 'scheduled', 'paused', 'draft')
),
entry_lines as (
  select j.id as journey_id, e.line, e.edge->>'target' as target,
         count(*) over (partition by j.id) as lines_from_entry,
         min(e.line) over (partition by j.id) as first_line
  from j
  cross join lateral jsonb_array_elements(j.edges) with ordinality as e(edge, line)
  where e.edge->>'source' in (select n->>'id' from jsonb_array_elements(j.nodes) n where n->>'type' = 'entry')
)
select j.name as journey, j.status,
       coalesce(n->'data'->>'ad_set_name', 'Meta Ad') as ad_set,
       (l.line = l.first_line) as ad_line_drawn_first,
       (select count(*) from public.journey_enrollments x where x.journey_id = j.id)
     + (select count(*) from public.marketing_journey_enrollments x where x.journey_id = j.id)
     + (select count(*) from public.inst_leads_journey_enrollments x where x.journey_id = j.id) as enrolled
from entry_lines l
join j on j.id = l.journey_id
cross join lateral jsonb_array_elements(j.nodes) n
where l.lines_from_entry > 1
  and n->>'id' = l.target
  and n->>'type' = 'meta_ad'
  and not exists (select 1 from jsonb_array_elements(j.edges) o where o->>'source' = n->>'id')
order by j.status, j.name;
