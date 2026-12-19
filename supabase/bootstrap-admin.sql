-- Replace the placeholder with the UUID of the one admin user created in
-- Supabase Authentication > Users. Run this once in the SQL Editor.
insert into public.store_admins (user_id)
values ('PASTE_ADMIN_USER_UUID_HERE')
on conflict (user_id) do nothing;
