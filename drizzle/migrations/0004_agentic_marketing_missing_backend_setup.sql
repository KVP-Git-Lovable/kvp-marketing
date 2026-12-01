create table if not exists public.agentic_marketing_runs (
  id uuid primary key default gen_random_uuid(),
  object text not null check (object in ('retailers','distributors','event_leads','leads','template','meta_campaign')),
  prompt text not null,
  status text not null default 'planned' check (status in ('planned','approved','rejected','failed')),
  plan jsonb,
  tool_calls jsonb not null default '[]'::jsonb,
  model text,
  journey_id uuid references public.journeys(id) on delete set null,
  template_id uuid references public.whatsapp_templates(id) on delete set null,
  meta_connector_campaign_id uuid references public.meta_connector_campaigns(id) on delete set null,
  created_by uuid,
  approved_by uuid,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
grant select on public.agentic_marketing_runs to authenticated;
grant all on public.agentic_marketing_runs to service_role;
alter table public.agentic_marketing_runs enable row level security;
create policy "agentic_marketing_runs_select_authenticated" on public.agentic_marketing_runs for select to authenticated using (auth.role() = 'authenticated');
create policy "agentic_marketing_runs_insert_admin" on public.agentic_marketing_runs for insert with check (public.is_system_admin(auth.uid()));
create policy "agentic_marketing_runs_update_admin" on public.agentic_marketing_runs for update using (public.is_system_admin(auth.uid()));
create policy "agentic_marketing_runs_delete_admin" on public.agentic_marketing_runs for delete using (public.is_system_admin(auth.uid()));
create index if not exists agentic_marketing_runs_created_idx on public.agentic_marketing_runs (created_at desc);
create index if not exists agentic_marketing_runs_created_by_idx on public.agentic_marketing_runs (created_by, created_at desc);

create table if not exists public.agentic_marketing_settings (
  id boolean primary key default true check (id),
  audience_cap int not null default 1000 check (audience_cap > 0),
  send_window_start int not null default 9 check (send_window_start between 0 and 23),
  send_window_end int not null default 21 check (send_window_end between 1 and 24),
  ad_spend_cap numeric not null default 1500 check (ad_spend_cap >= 0),
  cost_per_message numeric not null default 0.85 check (cost_per_message >= 0),
  updated_by uuid,
  updated_at timestamptz not null default now(),
  check (send_window_end > send_window_start)
);
grant select on public.agentic_marketing_settings to authenticated;
grant all on public.agentic_marketing_settings to service_role;
alter table public.agentic_marketing_settings enable row level security;
create policy "agentic_marketing_settings_select_authenticated" on public.agentic_marketing_settings for select to authenticated using (auth.role() = 'authenticated');
create policy "agentic_marketing_settings_insert_admin" on public.agentic_marketing_settings for insert with check (public.is_system_admin(auth.uid()));
create policy "agentic_marketing_settings_update_admin" on public.agentic_marketing_settings for update using (public.is_system_admin(auth.uid()));
insert into public.agentic_marketing_settings (id) values (true) on conflict (id) do nothing;

create or replace function public.agentic_marketing_set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists agentic_marketing_runs_updated_at on public.agentic_marketing_runs;
create trigger agentic_marketing_runs_updated_at before update on public.agentic_marketing_runs for each row execute function public.agentic_marketing_set_updated_at();

-- The marketing_contact_list_views database_type check already includes event; leave it unchanged.
-- User reference columns are plain UUIDs: application tables must not reference auth.users.
create table if not exists public.inst_leads_journey_enrollments (
  id uuid primary key default gen_random_uuid(),
  journey_id uuid not null references public.journeys(id) on delete cascade,
  lead_id uuid not null references public.inst_leads(id),
  current_node_id text,
  status text not null default 'active' check (status in ('active','completed','exited','failed','excluded')),
  enrolled_at timestamptz not null default now(),
  next_fire_at timestamptz,
  updated_at timestamptz not null default now(),
  retry_count integer not null default 0,
  unique (journey_id, lead_id)
);
grant select on public.inst_leads_journey_enrollments to authenticated;
grant all on public.inst_leads_journey_enrollments to service_role;
alter table public.inst_leads_journey_enrollments enable row level security;
create policy "inst_leads_journey_enrollments_select_authenticated" on public.inst_leads_journey_enrollments for select to authenticated using (auth.role() = 'authenticated');
create policy "inst_leads_journey_enrollments_insert_admin" on public.inst_leads_journey_enrollments for insert with check (public.is_system_admin(auth.uid()));
create policy "inst_leads_journey_enrollments_update_admin" on public.inst_leads_journey_enrollments for update using (public.is_system_admin(auth.uid()));
create policy "inst_leads_journey_enrollments_delete_admin" on public.inst_leads_journey_enrollments for delete using (public.is_system_admin(auth.uid()));
create index if not exists inst_leads_journey_enrollments_due_idx on public.inst_leads_journey_enrollments (status, next_fire_at);

create table if not exists public.inst_leads_journey_excluded_contacts (
  id uuid primary key default gen_random_uuid(),
  journey_id uuid not null references public.journeys(id) on delete cascade,
  lead_id uuid not null references public.inst_leads(id),
  reason text,
  excluded_at timestamptz not null default now(),
  unique (journey_id, lead_id)
);
grant select on public.inst_leads_journey_excluded_contacts to authenticated;
grant all on public.inst_leads_journey_excluded_contacts to service_role;
alter table public.inst_leads_journey_excluded_contacts enable row level security;
create policy "inst_leads_journey_excluded_select_authenticated" on public.inst_leads_journey_excluded_contacts for select to authenticated using (auth.role() = 'authenticated');
create policy "inst_leads_journey_excluded_insert_admin" on public.inst_leads_journey_excluded_contacts for insert with check (public.is_system_admin(auth.uid()));
create policy "inst_leads_journey_excluded_delete_admin" on public.inst_leads_journey_excluded_contacts for delete using (public.is_system_admin(auth.uid()));