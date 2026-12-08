-- Facidra database setup
-- Run once in Supabase SQL Editor.

create table if not exists public.family_trees (
    id text primary key,
    user_id uuid not null references auth.users(id) on delete cascade,
    title text not null default 'Untitled family tree',
    people_count integer not null default 0,
    updated_at timestamptz not null default now(),
    data jsonb not null
);

alter table public.family_trees enable row level security;

drop policy if exists "Users can view their own trees" on public.family_trees;
create policy "Users can view their own trees"
on public.family_trees for select to authenticated
using (auth.uid() = user_id);

drop policy if exists "Users can create their own trees" on public.family_trees;
create policy "Users can create their own trees"
on public.family_trees for insert to authenticated
with check (auth.uid() = user_id);

drop policy if exists "Users can update their own trees" on public.family_trees;
create policy "Users can update their own trees"
on public.family_trees for update to authenticated
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists "Users can delete their own trees" on public.family_trees;
create policy "Users can delete their own trees"
on public.family_trees for delete to authenticated
using (auth.uid() = user_id);

grant select, insert, update, delete on public.family_trees to authenticated;

-- Public profile rows mirror Supabase Auth accounts.
create table if not exists public.profiles (
    id uuid primary key references auth.users(id) on delete cascade,
    email text,
    created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "Users can view their own profile" on public.profiles;
create policy "Users can view their own profile"
on public.profiles for select to authenticated
using (auth.uid() = id);

grant select on public.profiles to authenticated;

create or replace function public.handle_new_facidra_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    insert into public.profiles (id, email)
    values (new.id, new.email)
    on conflict (id) do update set email = excluded.email;
    return new;
end;
$$;

drop trigger if exists on_facidra_auth_user_created on auth.users;
create trigger on_facidra_auth_user_created
after insert on auth.users
for each row execute procedure public.handle_new_facidra_user();

-- Backfill profiles for accounts that already exist.
insert into public.profiles (id, email)
select id, email from auth.users
on conflict (id) do update set email = excluded.email;
