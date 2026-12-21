-- Skin market map (Triggers & Signals): skin-related BUSINESSES (clinics, brands, salons) in Karnataka,
-- found from their own public websites. Two NEW tables; nothing existing is touched.
-- Business facts only: no patients, no social profiles, no individuals' private numbers.
-- Needs 20261216090000_signals.sql (signal_runs) first. Safe to run twice.

create table if not exists public.signal_market_businesses (
  id uuid primary key default gen_random_uuid(),
  domain text not null unique,
  name text not null,
  biz_type text not null default 'other' check (biz_type in ('clinic','brand','salon','other')),
  city text,
  places text[] not null default '{}',
  treatments text[] not null default '{}',
  size_band text not null default 'small' check (size_band in ('small','mid','large')),
  doctors int not null default 0,
  address text,
  emails text[] not null default '{}',
  phones text[] not null default '{}',
  leaders jsonb not null default '[]'::jsonb,
  source_pages jsonb not null default '[]'::jsonb,
  found_by_query text,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  last_run_id uuid references public.signal_runs(id) on delete set null,
  state text not null default 'new' check (state in ('new','saved','removed')),
  created_at timestamptz not null default now()
);
create index if not exists signal_market_biz_seen_idx on public.signal_market_businesses (last_seen desc);
create index if not exists signal_market_biz_state_idx on public.signal_market_businesses (state);

create table if not exists public.signal_market_queries (
  query text primary key,
  ran_at timestamptz not null default now()
);

alter table public.signal_market_businesses enable row level security;
alter table public.signal_market_queries enable row level security;
drop policy if exists "signal_market_biz_select_admin" on public.signal_market_businesses;
create policy "signal_market_biz_select_admin" on public.signal_market_businesses
  for select using (is_system_admin(auth.uid()));
drop policy if exists "signal_market_biz_update_admin" on public.signal_market_businesses;
create policy "signal_market_biz_update_admin" on public.signal_market_businesses
  for update using (is_system_admin(auth.uid()));
drop policy if exists "signal_market_biz_delete_admin" on public.signal_market_businesses;
create policy "signal_market_biz_delete_admin" on public.signal_market_businesses
  for delete using (is_system_admin(auth.uid()));

grant select, update, delete on public.signal_market_businesses to authenticated;
grant all on public.signal_market_businesses to service_role;
grant all on public.signal_market_queries to service_role;

notify pgrst, 'reload schema';
