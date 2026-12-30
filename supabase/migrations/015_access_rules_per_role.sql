-- One pass over the access rules: each role reads and writes what its screens
-- need. Row level security decides which rows; the guard triggers below decide
-- which columns, because clients, editors and admins share one database role
-- (authenticated) and column grants cannot tell them apart.

-- ── Leftovers from 001 ───────────────────────────────────────────────────────
-- 003 replaced these with policies built on is_admin(), but dropped them under a
-- different name. The one on users queries users, so it recurses.
drop policy if exists admin_bypass_users       on users;
drop policy if exists admin_bypass_cp          on client_profiles;
drop policy if exists admin_bypass_ep          on editor_profiles;
drop policy if exists admin_bypass_subs        on subscriptions;
drop policy if exists admin_bypass_requests    on requests;
drop policy if exists admin_bypass_deliverable on deliverables;
drop policy if exists admin_bypass_revcomments on revision_comments;
drop policy if exists admin_bypass_messages    on messages;
drop policy if exists admin_bypass_payouts     on editor_payouts;
drop policy if exists admin_bypass_notifs      on notifications;
drop policy if exists admin_bypass_actions     on admin_actions;

-- ── users: own row, own email ────────────────────────────────────────────────
drop policy if exists users_self on users;
drop policy if exists users_read_self on users;
drop policy if exists users_insert_self on users;
drop policy if exists users_update_self on users;
create policy users_read_self on users
  for select using (id = (select auth.uid()));
create policy users_insert_self on users
  for insert with check (
    id = (select auth.uid())
    and lower(email) = lower((select auth.jwt()) ->> 'email')
  );
create policy users_update_self on users
  for update using (id = (select auth.uid()));

-- ── editor_profiles ──────────────────────────────────────────────────────────
-- A client sees the public part of the profile of editors on their own requests.
-- A function instead of a policy, because a policy would return the whole row.
drop policy if exists clients_read_assigned_editor_profiles on editor_profiles;

create or replace function public.assigned_editors()
returns table (user_id uuid, display_name text, avatar_url text, rating numeric)
language sql
stable
security definer
set search_path = public
as $$
  select e.user_id, e.display_name, e.avatar_url, e.rating
  from editor_profiles e
  where exists (
    select 1 from requests r
    where r.editor_id = e.user_id and r.client_id = (select auth.uid())
  );
$$;
revoke execute on function public.assigned_editors() from public, anon;
grant execute on function public.assigned_editors() to authenticated;

drop policy if exists editor_profile on editor_profiles;
drop policy if exists editor_profile_read on editor_profiles;
drop policy if exists editor_profile_insert on editor_profiles;
drop policy if exists editor_profile_update on editor_profiles;
create policy editor_profile_read on editor_profiles
  for select using (user_id = (select auth.uid()));
create policy editor_profile_insert on editor_profiles
  for insert with check (user_id = (select auth.uid()));
create policy editor_profile_update on editor_profiles
  for update using (user_id = (select auth.uid()));

-- Editors edit their own profile, but the platform keeps the score. New editors
-- start inactive and get work once an admin switches them on.
-- current_user is "authenticated" only for direct API calls: server functions,
-- cron jobs and security definer functions run as another role and pass through.
create or replace function public.guard_editor_profile()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user <> 'authenticated' or is_admin() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.is_active           := false;
    new.rating              := 5.0;
    new.completed_count     := 0;
    new.current_queue_count := 0;
    new.unresponsive_count  := 0;
  elsif (new.is_active, new.rating, new.completed_count, new.current_queue_count, new.unresponsive_count)
     is distinct from
        (old.is_active, old.rating, old.completed_count, old.current_queue_count, old.unresponsive_count)
  then
    raise exception 'EDITOR_FIELD_READ_ONLY';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_editor_profile on editor_profiles;
create trigger trg_guard_editor_profile
before insert or update on editor_profiles
for each row execute function guard_editor_profile();

-- ── requests: clients read, approve, ask for changes, swap the editor ────────
-- Creating a request costs credits, so it goes through submit_request() (016).
drop policy if exists client_requests on requests;
drop policy if exists client_requests_read on requests;
drop policy if exists client_requests_update on requests;
create policy client_requests_read on requests
  for select using (client_id = (select auth.uid()));
create policy client_requests_update on requests
  for update using (client_id = (select auth.uid()));

create or replace function public.guard_client_request()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  movable constant text[] := array['status', 'editor_id', 'due_at', 'revision_round', 'approved_at', 'updated_at'];
begin
  if current_user <> 'authenticated' or is_admin() then
    return new;
  end if;

  if to_jsonb(new) - movable is distinct from to_jsonb(old) - movable then
    raise exception 'REQUEST_FIELD_READ_ONLY';
  end if;

  -- Approve a delivery.
  if old.status = 'delivered' and new.status = 'approved'
     and new.editor_id is not distinct from old.editor_id
     and new.due_at is not distinct from old.due_at
     and new.revision_round = old.revision_round
  then
    new.approved_at := now();
    return new;
  end if;

  -- Ask for the next round of changes. The limit of 3 is in 005.
  if old.status = 'delivered' and new.status = 'in_revision'
     and new.editor_id is not distinct from old.editor_id
     and new.due_at is not distinct from old.due_at
     and new.approved_at is not distinct from old.approved_at
     and new.revision_round = old.revision_round + 1
  then
    return new;
  end if;

  -- Swap the editor: back to the queue. match-editor picks the next one.
  if old.status not in ('approved', 'abandoned') and new.status = 'pending_match'
     and new.editor_id is null
     and new.approved_at is not distinct from old.approved_at
     and new.revision_round = old.revision_round
  then
    return new;
  end if;

  raise exception 'REQUEST_CHANGE_NOT_ALLOWED';
end;
$$;

drop trigger if exists trg_guard_client_request on requests;
create trigger trg_guard_client_request
before update on requests
for each row execute function guard_client_request();

-- ── messages: write as yourself, mark the other side's messages as read ──────
drop policy if exists msg_access on messages;
drop policy if exists msg_read on messages;
drop policy if exists msg_send on messages;
drop policy if exists msg_mark_read on messages;
create policy msg_read on messages
  for select using (
    exists (
      select 1 from requests r
      where r.id = messages.request_id
        and (r.client_id = (select auth.uid()) or r.editor_id = (select auth.uid()))
    )
  );
create policy msg_send on messages
  for insert with check (
    sender_id = (select auth.uid())
    and exists (
      select 1 from requests r
      where r.id = messages.request_id
        and (r.client_id = (select auth.uid()) or r.editor_id = (select auth.uid()))
    )
  );
create policy msg_mark_read on messages
  for update using (
    sender_id <> (select auth.uid())
    and exists (
      select 1 from requests r
      where r.id = messages.request_id
        and (r.client_id = (select auth.uid()) or r.editor_id = (select auth.uid()))
    )
  );
revoke update on messages from anon, authenticated;
grant update (read_at) on messages to authenticated;

-- ── revision_comments: write and delete your own ─────────────────────────────
drop policy if exists revcomment_access on revision_comments;
drop policy if exists revcomment_read on revision_comments;
drop policy if exists revcomment_write on revision_comments;
drop policy if exists revcomment_delete on revision_comments;
create policy revcomment_read on revision_comments
  for select using (
    exists (
      select 1 from deliverables d
      join requests r on r.id = d.request_id
      where d.id = revision_comments.deliverable_id
        and (r.client_id = (select auth.uid()) or r.editor_id = (select auth.uid()))
    )
  );
create policy revcomment_write on revision_comments
  for insert with check (
    created_by = (select auth.uid())
    and exists (
      select 1 from deliverables d
      join requests r on r.id = d.request_id
      where d.id = revision_comments.deliverable_id
        and (r.client_id = (select auth.uid()) or r.editor_id = (select auth.uid()))
    )
  );
create policy revcomment_delete on revision_comments
  for delete using (created_by = (select auth.uid()));

-- ── admin_actions: the only entry a client writes is an editor swap ──────────
drop policy if exists client_insert_admin_actions on admin_actions;
create policy client_insert_admin_actions on admin_actions
  for insert to authenticated
  with check (
    action_type = 'editor_swap'
    and target_type = 'request'
    and (admin_id is null or admin_id = (select auth.uid()))
    and exists (
      select 1 from requests r
      where r.id = admin_actions.target_id and r.client_id = (select auth.uid())
    )
  );

-- ── Storage: images only, 5 MB, each account in its own folder ───────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('avatars',      'avatars',      true, 5242880, array['image/jpeg', 'image/png', 'image/webp']),
  ('brand-assets', 'brand-assets', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "brand_assets_owner_all" on storage.objects;
create policy "brand_assets_owner_all"
  on storage.objects for all to authenticated
  using (
    bucket_id = 'brand-assets'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'brand-assets'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
