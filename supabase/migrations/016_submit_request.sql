-- Submitting a request: work out the price, take the credits and create the
-- request in one transaction. If any step fails, nothing is charged. The price
-- comes from platform_config, never from the browser.
create or replace function public.submit_request(
  p_edit_type     text,
  p_aspect_ratios text[],
  p_brief         jsonb,
  p_footage_url   text,
  p_footage_type  text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  costs  jsonb;
  cost   integer;
  new_id uuid;
begin
  if p_edit_type is null or p_edit_type not in ('basic', 'standard', 'premium')
     or coalesce(cardinality(p_aspect_ratios), 0) = 0
  then
    raise exception 'INVALID_REQUEST';
  end if;

  select value into costs from platform_config where key = 'edit_costs';

  -- 9:16 is included; every other format is an extra.
  cost := (costs ->> p_edit_type)::integer
        + (costs ->> 'extra_ratio')::integer
        * (select count(*)::integer from unnest(p_aspect_ratios) ratio where ratio <> '9:16');

  perform deduct_credits(cost); -- raises INSUFFICIENT_CREDITS

  insert into requests (client_id, edit_type, credits_cost, brief, footage_url, footage_type, aspect_ratios)
  values (auth.uid(), p_edit_type, cost, coalesce(p_brief, '{}'), p_footage_url, p_footage_type, p_aspect_ratios)
  returning id into new_id;

  return new_id;
end;
$$;

revoke execute on function public.submit_request(text, text[], jsonb, text, text) from public, anon;
grant execute on function public.submit_request(text, text[], jsonb, text, text) to authenticated;

-- Credits are only spent through submit_request now.
revoke execute on function public.deduct_credits(integer) from authenticated;
