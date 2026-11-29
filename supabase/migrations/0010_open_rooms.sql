-- Open rooms join the same list quick pair already searches.
--
-- Until now only a quick-pair search wrote to `match_queue`, so a player who
-- pressed "Create a room" in the lobby and sat waiting was invisible: anyone
-- searching had to open a room of their own, and the two waited at each other.
-- These two functions let a host list the room it already has (and withdraw it
-- when the seat fills), so searching genuinely means "look for an open room,
-- then open one if there is none".
--
-- `refreshed_at` keeps a listing alive while its host is still on screen and
-- still lets an abandoned one expire: a closed tab stops sending heartbeats.

alter table public.match_queue
  add column if not exists refreshed_at timestamptz not null default now();

/*
 * Lists (or refreshes) this player's waiting room. One row per player, so a
 * host holding a new code replaces its previous listing rather than stacking.
 * `created_at` is left alone on update: the queue is served oldest first, and
 * refreshing a room must not send it to the back.
 */
create or replace function public.publish_room(
  p_code text,
  p_control text,
  p_identity jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'publish_room requires an authenticated user'
      using errcode = '28000';
  end if;

  insert into public.match_queue (user_id, code, control, identity)
  values (
    auth.uid(),
    upper(p_code),
    p_control,
    coalesce(p_identity, '{}'::jsonb)
  )
  on conflict (user_id) do update
    set code = excluded.code,
        control = excluded.control,
        identity = excluded.identity,
        refreshed_at = now();
end;
$$;

/* Takes this room out of the list — the seat filled, or the host left. */
create or replace function public.withdraw_room(p_code text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.match_queue
   where user_id = auth.uid()
     and code = upper(p_code);
$$;

/*
 * Pair me with the longest-waiting open room on the same clock, or list mine.
 *
 * Unchanged from 0007 apart from the staleness check: a listed room counts as
 * live while its host keeps refreshing it, so a player waiting a long time is
 * not silently dropped, and a room whose tab was closed still expires.
 */
create or replace function public.find_match(
  p_control text,
  p_identity jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_waiting public.match_queue;
  v_code text;
begin
  if auth.uid() is null then
    raise exception 'find_match requires an authenticated user'
      using errcode = '28000';
  end if;

  delete from public.match_queue
  where coalesce(refreshed_at, created_at) < now() - interval '3 minutes';

  delete from public.match_queue where user_id = auth.uid();

  select *
    into v_waiting
    from public.match_queue
   where control = p_control
   order by created_at
   limit 1
     for update skip locked;

  if v_waiting.id is not null then
    delete from public.match_queue where id = v_waiting.id;
    return jsonb_build_object(
      'role', 'guest',
      'code', v_waiting.code,
      'opponent', v_waiting.identity
    );
  end if;

  v_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
  insert into public.match_queue (user_id, code, control, identity)
  values (auth.uid(), v_code, p_control, coalesce(p_identity, '{}'::jsonb));

  return jsonb_build_object('role', 'host', 'code', v_code, 'opponent', null);
end;
$$;

revoke all on function public.publish_room(text, text, jsonb) from public, anon;
grant execute on function public.publish_room(text, text, jsonb) to authenticated;
revoke all on function public.withdraw_room(text) from public, anon;
grant execute on function public.withdraw_room(text) to authenticated;
