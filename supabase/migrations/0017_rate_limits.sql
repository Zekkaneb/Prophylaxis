-- Per-account rate limiting for the two Edge Functions.
--
-- Both functions spend real resources per request: `game-move` parses a
-- position, writes a row and broadcasts to Realtime; `upload-avatar` decodes
-- base64 and rewrites an object. Neither had a ceiling, so one signed-in
-- account could drive either of them as fast as the network allowed — the
-- cheapest way to run up a bill without breaking a single rule.
--
-- The counter lives in Postgres rather than in the function's memory: each
-- invocation may run in a fresh isolate, so an in-process counter would reset
-- constantly and never limit anything.
--
-- Fixed window, one row per (user, action). A fixed window lets a caller spend
-- the whole allowance at the end of one window and again at the start of the
-- next — twice the budget across a boundary — which is acceptable for a cost
-- ceiling and keeps the table at a single row per account instead of a log.
--
-- Safe to run more than once.

create table if not exists public.rate_limits (
  user_id uuid not null references auth.users (id) on delete cascade,
  -- The Edge Function name (`game-move`, `upload-avatar`).
  action text not null,
  window_start timestamptz not null default now(),
  count integer not null default 0,
  primary key (user_id, action)
);

alter table public.rate_limits enable row level security;

/* No policy on purpose: the only reader is the Edge Function's service role,
   which bypasses RLS. A player has no business seeing or resetting a counter,
   theirs or anyone else's. */
revoke all on public.rate_limits from anon, authenticated;

/*
 * Spends one unit of an allowance and answers whether the caller may proceed.
 *
 * Returns true while the count is within `p_limit` for the current window and
 * false once it is not, so the caller can answer 429 without knowing how the
 * window works. The upsert does the check and the increment in one statement,
 * which is what makes two concurrent requests unable to both spend the last
 * unit: the row is locked for the duration of the update.
 *
 * A null user, action or nonsensical limit answers false rather than throwing —
 * the function should refuse the request, not fail with a 500.
 */
create or replace function public.consume_rate_limit(
  p_user uuid,
  p_action text,
  p_limit integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  /* Capped here rather than by a constraint: this is the only writer, and it is
     the only place an unbounded key could come from. */
  v_action text := left(coalesce(p_action, ''), 32);
  v_cutoff timestamptz;
  v_count integer;
begin
  if p_user is null or v_action = '' then
    return false;
  end if;

  if p_limit is null or p_limit < 1 or p_window_seconds is null or p_window_seconds < 1 then
    return false;
  end if;

  v_cutoff := now() - make_interval(secs => p_window_seconds);

  insert into public.rate_limits (user_id, action, window_start, count)
  values (p_user, v_action, now(), 1)
  on conflict (user_id, action) do update
    set count = case
                  when public.rate_limits.window_start <= v_cutoff then 1
                  else public.rate_limits.count + 1
                end,
        /* A new window starts with this request, so the next one is measured
           from here rather than from the previous window's first request. */
        window_start = case
                         when public.rate_limits.window_start <= v_cutoff then now()
                         else public.rate_limits.window_start
                       end
  returning count into v_count;

  return v_count <= p_limit;
end;
$$;

revoke all on function public.consume_rate_limit(uuid, text, integer, integer)
  from public, anon, authenticated;

-- The Edge Functions reach it with the service role, as with `finish_game`.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.consume_rate_limit(uuid, text, integer, integer) to service_role';
  end if;
end;
$$;
