-- Bot Paneleiro product catalog
-- Run this in the Supabase SQL Editor before deploying the site.

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 70),
  description text not null check (char_length(btrim(description)) between 1 and 240),
  price numeric(10, 2) not null check (price >= 0),
  download_url text not null check (
    char_length(download_url) <= 2048
    and download_url ~* '^https?://'
  ),
  is_published boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists products_public_created_idx
  on public.products (created_at desc)
  where is_published is true;

create table if not exists public.store_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.products enable row level security;
alter table public.store_admins enable row level security;

-- This helper can read the private allowlist. It returns only a boolean.
create or replace function public.is_store_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.store_admins
    where user_id = (select auth.uid())
  );
$$;

revoke all on function public.is_store_admin() from PUBLIC, anon, authenticated;
grant execute on function public.is_store_admin() to authenticated;

-- Remove broad default grants, then grant only the columns and operations used.
revoke all privileges on table public.products from PUBLIC, anon, authenticated;
revoke all privileges on table public.store_admins from PUBLIC, anon, authenticated;

grant select (id, name, description, price, download_url, is_published, created_at)
  on table public.products to anon, authenticated;
grant insert (name, description, price, download_url, is_published)
  on table public.products to authenticated;
grant update (name, description, price, download_url, is_published)
  on table public.products to authenticated;
grant delete on table public.products to authenticated;

drop policy if exists "Anyone can read published products" on public.products;
create policy "Anyone can read published products"
  on public.products for select to anon
  using (is_published is true);

drop policy if exists "Signed-in visitors can read published products" on public.products;
create policy "Signed-in visitors can read published products"
  on public.products for select to authenticated
  using (is_published is true);

drop policy if exists "MFA admins can read all products" on public.products;
create policy "MFA admins can read all products"
  on public.products for select to authenticated
  using (
    (select public.is_store_admin())
    and (select auth.jwt() ->> 'aal') = 'aal2'
  );

drop policy if exists "MFA admins can insert products" on public.products;
create policy "MFA admins can insert products"
  on public.products for insert to authenticated
  with check (
    (select public.is_store_admin())
    and (select auth.jwt() ->> 'aal') = 'aal2'
  );

drop policy if exists "MFA admins can update products" on public.products;
create policy "MFA admins can update products"
  on public.products for update to authenticated
  using (
    (select public.is_store_admin())
    and (select auth.jwt() ->> 'aal') = 'aal2'
  )
  with check (
    (select public.is_store_admin())
    and (select auth.jwt() ->> 'aal') = 'aal2'
  );

drop policy if exists "MFA admins can delete products" on public.products;
create policy "MFA admins can delete products"
  on public.products for delete to authenticated
  using (
    (select public.is_store_admin())
    and (select auth.jwt() ->> 'aal') = 'aal2'
  );

-- store_admins has RLS enabled and no client table grants. Manage it only
-- from the Supabase Dashboard's SQL Editor using the postgres owner role.
