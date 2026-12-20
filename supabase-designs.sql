-- Facidra saved design storage
-- Run once in Supabase Dashboard -> SQL Editor.

create table if not exists public.family_tree_designs (
    id uuid primary key,
    user_id uuid not null references auth.users(id) on delete cascade,
    tree_id text not null references public.family_trees(id) on delete cascade,
    title text not null default 'Family tree design',
    style_name text not null default 'Design',
    image_path text not null unique,
    preview_path text,
    image_url text,
    image_width integer not null check (image_width > 0),
    image_height integer not null check (image_height > 0),
    boxes jsonb not null default '[]'::jsonb,
    show_birth boolean not null default true,
    show_death boolean not null default true,
    fill_color text not null default '#eee7d9',
    created_at timestamptz not null default now()
);

alter table public.family_tree_designs add column if not exists preview_path text;

alter table public.family_tree_designs enable row level security;

drop policy if exists "Users can view their own family tree designs" on public.family_tree_designs;
create policy "Users can view their own family tree designs"
    on public.family_tree_designs for select to authenticated
    using (auth.uid() = user_id);

drop policy if exists "Users can save their own family tree designs" on public.family_tree_designs;
create policy "Users can save their own family tree designs"
    on public.family_tree_designs for insert to authenticated
    with check (
        auth.uid() = user_id
        and exists (
            select 1 from public.family_trees t
            where t.id = tree_id and t.user_id = auth.uid()
        )
    );

drop policy if exists "Users can update their own family tree designs" on public.family_tree_designs;
create policy "Users can update their own family tree designs"
    on public.family_tree_designs for update to authenticated
    using ((select auth.uid()) = user_id)
    with check (
        (select auth.uid()) = user_id
        and exists (
            select 1 from public.family_trees t
            where t.id = tree_id and t.user_id = (select auth.uid())
        )
    );

drop policy if exists "Users can delete their own family tree designs" on public.family_tree_designs;
create policy "Users can delete their own family tree designs"
    on public.family_tree_designs for delete to authenticated
    using (auth.uid() = user_id);

grant select, insert, update, delete on public.family_tree_designs to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('family-tree-designs', 'family-tree-designs', false, 52428800, array['image/png','image/jpeg'])
on conflict (id) do update set public = false, file_size_limit = 52428800, allowed_mime_types = array['image/png','image/jpeg'];

drop policy if exists "Users can read their own saved designs" on storage.objects;
create policy "Users can read their own saved designs"
    on storage.objects for select to authenticated
    using (
        bucket_id = 'family-tree-designs'
        and (storage.foldername(name))[1] = auth.uid()::text
    );

drop policy if exists "Users can upload their own saved designs" on storage.objects;
create policy "Users can upload their own saved designs"
    on storage.objects for insert to authenticated
    with check (
        bucket_id = 'family-tree-designs'
        and (storage.foldername(name))[1] = auth.uid()::text
    );

drop policy if exists "Users can delete their own saved designs" on storage.objects;
create policy "Users can delete their own saved designs"
    on storage.objects for delete to authenticated
    using (
        bucket_id = 'family-tree-designs'
        and (storage.foldername(name))[1] = auth.uid()::text
    );
