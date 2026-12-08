-- Facidra family-tree cloud storage
-- Run once in Supabase Dashboard -> SQL Editor -> New query.

create table if not exists public.family_trees (
    id text primary key,
    user_id uuid not null references auth.users(id) on delete cascade,
    title text not null default 'Untitled family tree',
    people_count integer not null default 0,
    updated_at timestamptz not null default now(),
    data jsonb not null
);

alter table public.family_trees enable row level security;

drop policy if exists "Users can read their own family trees" on public.family_trees;
create policy "Users can read their own family trees"
    on public.family_trees for select
    to authenticated
    using (auth.uid() = user_id);

drop policy if exists "Users can create their own family trees" on public.family_trees;
create policy "Users can create their own family trees"
    on public.family_trees for insert
    to authenticated
    with check (auth.uid() = user_id);

drop policy if exists "Users can update their own family trees" on public.family_trees;
create policy "Users can update their own family trees"
    on public.family_trees for update
    to authenticated
    using (auth.uid() = user_id)
    with check (auth.uid() = user_id);

drop policy if exists "Users can delete their own family trees" on public.family_trees;
create policy "Users can delete their own family trees"
    on public.family_trees for delete
    to authenticated
    using (auth.uid() = user_id);

grant select, insert, update, delete on public.family_trees to authenticated;
