-- The website fills in only these columns of users. admin_role is given by hand
-- by the project owner, so the API roles have no write access to it.
revoke insert, update, delete, truncate on public.users from public, anon, authenticated;
grant insert (id, email, role, region, currency) on public.users to authenticated;
grant update (region, currency) on public.users to authenticated;

-- At sign-up an account is a client or an editor. Restrictive, so it applies on
-- top of every other insert policy.
drop policy if exists users_signup_role on public.users;
create policy users_signup_role on public.users
  as restrictive for insert to anon, authenticated
  with check (role in ('client', 'editor'));
