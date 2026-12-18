-- Social buzz via news (Triggers & Signals): topic cards for weddings and skin concerns, tagged with
-- the platform a published article says a post was made on. One NEW table; nothing existing is touched.
-- Aggregate only: no usernames, handles, contacts, profile links or private people's names.
-- Needs 20261216090000_signals.sql (signal_runs) first. Safe to run twice.

create table if not exists public.signal_buzz (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.signal_runs(id) on delete cascade,
  rank int not null,
  topic text not null,
  platform text not null default 'none' check (platform in ('instagram','linkedin','facebook','x','youtube','whatsapp','none')),
  mentions int not null default 0,
  outlets int not null default 0,
  region text not null check (region in ('mangalore','karnataka','india')),
  figure_role text,
  examples jsonb not null default '[]'::jsonb,
  quote_withheld boolean not null default false,
  sources jsonb not null default '[]'::jsonb,
  why_now text,
  campaign_angle text,
  score int not null default 0,
  reliability text not null check (reliability in ('high','medium','low')),
  reliability_reason text,
  state text not null default 'new' check (state in ('new','saved','dismissed')),
  created_at timestamptz not null default now()
);
create index if not exists signal_buzz_run_idx on public.signal_buzz (run_id, rank);
create index if not exists signal_buzz_state_idx on public.signal_buzz (state, created_at desc);

alter table public.signal_buzz enable row level security;
drop policy if exists "signal_buzz_select_authenticated" on public.signal_buzz;
create policy "signal_buzz_select_authenticated" on public.signal_buzz
  for select to authenticated using (auth.role() = 'authenticated');
drop policy if exists "signal_buzz_update_admin" on public.signal_buzz;
create policy "signal_buzz_update_admin" on public.signal_buzz
  for update using (is_system_admin(auth.uid()));

grant select, update on public.signal_buzz to authenticated;
grant all on public.signal_buzz to service_role;

notify pgrst, 'reload schema';
