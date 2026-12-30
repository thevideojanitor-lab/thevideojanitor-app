-- Credits from payments. Razorpay may deliver the same webhook more than once,
-- so every payment is written down and only counts the first time. The payment
-- row and the credits are saved in the same transaction.
create table if not exists processed_payments (
  payment_id   text primary key,
  processed_at timestamptz not null default now()
);
alter table processed_payments enable row level security; -- no policies: server only
revoke all on processed_payments from anon, authenticated;

-- Monthly charge: the balance is reset to the plan's credits (no rollover).
-- Returns false when this payment was already processed.
create or replace function public.grant_plan_credits(
  p_payment_id      text,
  p_subscription_id text,
  p_credits         integer,
  p_amount          integer,
  p_renews_at       timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into processed_payments (payment_id) values (p_payment_id) on conflict do nothing;
  if not found then
    return false;
  end if;

  update subscriptions
  set status = 'active',
      credits_total = p_credits,
      credits_remaining = p_credits,
      amount_paid = p_amount,
      renews_at = p_renews_at,
      updated_at = now()
  where gateway_subscription_id = p_subscription_id;
  if not found then
    raise exception 'SUBSCRIPTION_NOT_FOUND';
  end if;

  return true;
end;
$$;

-- Credit pack: added on top of the active subscription.
-- Returns false when this payment was already processed.
create or replace function public.grant_pack_credits(
  p_payment_id text,
  p_client_id  uuid,
  p_credits    integer
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into processed_payments (payment_id) values (p_payment_id) on conflict do nothing;
  if not found then
    return false;
  end if;

  update subscriptions
  set credits_remaining = credits_remaining + p_credits,
      updated_at = now()
  where id = (
    select id from subscriptions
    where client_id = p_client_id and status = 'active'
    order by created_at desc
    limit 1
  );
  if not found then
    raise exception 'NO_ACTIVE_SUBSCRIPTION'; -- undoes the insert, so a retry can succeed
  end if;

  return true;
end;
$$;

revoke execute on function public.grant_plan_credits(text, text, integer, integer, timestamptz) from public, anon, authenticated;
revoke execute on function public.grant_pack_credits(text, uuid, integer) from public, anon, authenticated;
grant execute on function public.grant_plan_credits(text, text, integer, integer, timestamptz) to service_role;
grant execute on function public.grant_pack_credits(text, uuid, integer) to service_role;
