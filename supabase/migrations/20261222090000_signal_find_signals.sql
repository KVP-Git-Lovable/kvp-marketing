-- Find Signals (KVP Marketing): region tiers Mangalore, Udupi, Karnataka, South India, India; and FMCG
-- market-map rows. Widens two region checks, widens biz_type, adds one column. Existing rows stay valid.
-- Safe to run twice.
do $$
declare t text; c record;
begin
  foreach t in array array['signal_trends','signal_buzz'] loop
    for c in select conname from pg_constraint where conrelid = ('public.' || t)::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%region%' loop
      execute format('alter table public.%I drop constraint %I', t, c.conname);
    end loop;
    execute format('alter table public.%I add constraint %I check (region in (''mangalore'',''udupi'',''karnataka'',''south_india'',''india''))', t, t || '_region_tier_check');
  end loop;
  for c in select conname from pg_constraint where conrelid = 'public.signal_market_businesses'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%biz_type%' loop
    execute format('alter table public.signal_market_businesses drop constraint %I', c.conname);
  end loop;
  alter table public.signal_market_businesses add constraint signal_market_biz_type_check
    check (biz_type in ('clinic','brand','salon','other','manufacturer','retailer','distributor'));
end $$;
alter table public.signal_market_businesses add column if not exists domain_kind text not null default 'skin';
notify pgrst, 'reload schema';
