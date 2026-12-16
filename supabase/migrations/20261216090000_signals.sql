-- Triggers & Signals: a prompt goes in, the top published business signals come out.
-- Two new tables only; nothing existing is touched. Writes come from the `signals` edge
-- function (service role); these policies only govern direct client reads and the
-- save / dismiss buttons. Safe to run twice.

create table if not exists public.signal_runs (
  id uuid primary key default gen_random_uuid(),
  prompt text not null,
  filters jsonb not null default '{}'::jsonb,
  plan jsonb,
  status text not null default 'running' check (status in ('running','done','failed')),
  stats jsonb not null default '{}'::jsonb,
  error text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists signal_runs_created_idx on public.signal_runs (created_at desc);
create index if not exists signal_runs_user_idx on public.signal_runs (created_by, created_at desc);

create table if not exists public.signals (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.signal_runs(id) on delete cascade,
  rank int not null,
  headline text not null,
  company text,
  person text,
  designation text,
  region text,
  pain_point text not null,
  evidence text not null,
  why_it_matters text,
  score int not null default 0,
  reliability text not null check (reliability in ('high','medium','low')),
  reliability_reason text,
  sources jsonb not null default '[]'::jsonb,
  state text not null default 'new' check (state in ('new','saved','dismissed')),
  created_at timestamptz not null default now()
);
create index if not exists signals_run_idx on public.signals (run_id, rank);
create index if not exists signals_state_idx on public.signals (state, created_at desc);

alter table public.signal_runs enable row level security;
alter table public.signals enable row level security;

drop policy if exists "signal_runs_select_authenticated" on public.signal_runs;
create policy "signal_runs_select_authenticated" on public.signal_runs
  for select to authenticated using (auth.role() = 'authenticated');
drop policy if exists "signals_select_authenticated" on public.signals;
create policy "signals_select_authenticated" on public.signals
  for select to authenticated using (auth.role() = 'authenticated');
drop policy if exists "signals_update_admin" on public.signals;
create policy "signals_update_admin" on public.signals
  for update using (is_system_admin(auth.uid()));

grant select on public.signal_runs to authenticated;
grant select, update on public.signals to authenticated;
grant all on public.signal_runs to service_role;
grant all on public.signals to service_role;
