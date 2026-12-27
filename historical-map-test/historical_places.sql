create table public.historical_places (
 slug text primary key check (slug ~ '^[a-z0-9-]+$'),
 name text not null,
 year integer not null check (year between 1808 and 1864),
 longitude double precision not null check (longitude between -180 and 180),
 latitude double precision not null check (latitude between -90 and 90),
 size_m integer not null check (size_m between 100 and 10000),
 revision text not null check (revision ~ '^[a-f0-9]{16}$'),
 updated_at timestamptz not null default now()
);
alter table public.historical_places enable row level security;
revoke all on public.historical_places from anon, authenticated;
grant select on public.historical_places to anon, authenticated;
grant select,insert,update,delete on public.historical_places to service_role;
create policy "Public can read published historical places" on public.historical_places for select to anon,authenticated using (true);