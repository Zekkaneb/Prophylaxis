-- The game, the clock and the rating now live on the server.
--
-- Before this file, a finished online game called `applyRatedGame` in the
-- browser: the two clients agreed on a result over a broadcast channel and each
-- wrote its own Elo. A player could send a `resign` for the opponent's colour,
-- or simply call the same local function with `score: 1`. Nothing on the server
-- was involved, so nothing could be checked.
--
-- From here on:
--
--   * `create_game` seats the host and opens the room;
--   * `join_game` seats the guest (and is the only way into a room);
--   * the `game-move` Edge Function validates every move with chess.js, deducts
--     the clock from `last_move_at`, and writes the position;
--   * `finish_game` is the only writer of a result and of
--     `player_ratings`, and it is NOT granted to `authenticated` — only the
--     Edge Function's service role can call it.
--
-- Safe to run more than once.

-- ------------------------------------------------------------------- history --

create table if not exists public.game_history (
  game_id uuid primary key references public.games (id) on delete cascade,
  code text not null,
  control text not null,
  result text not null check (result in ('1-0', '0-1', '1/2-1/2')),
  reason text,
  white_user uuid references auth.users (id) on delete set null,
  black_user uuid references auth.users (id) on delete set null,
  white_rating_before integer,
  black_rating_before integer,
  white_rating_after integer,
  black_rating_after integer,
  rated boolean not null default true,
  finished_at timestamptz not null default now()
);

alter table public.game_history enable row level security;

drop policy if exists "a finished game is visible to its two players" on public.game_history;
create policy "a finished game is visible to its two players"
  on public.game_history
  for select
  to authenticated
  using (public.can_see_game(game_id));

revoke all on public.game_history from anon, authenticated;
grant select on public.game_history to authenticated;

-- -------------------------------------------------------------- rating engine --

/* The category a clock belongs to; mirrors `categoryForSeconds` in the client. */
create or replace function public.rating_category(p_initial_ms integer)
returns text
language sql
immutable
as $$
  select case
    when p_initial_ms = 0 then 'classical'
    when p_initial_ms < 180000 then 'bullet'
    when p_initial_ms < 600000 then 'blitz'
    when p_initial_ms < 1800000 then 'rapid'
    else 'classical'
  end;
$$;

revoke all on function public.rating_category(integer) from public, anon;
grant execute on function public.rating_category(integer) to authenticated;

/*
 * One game's rating change, with the same K bands, milestones and clamps as
 * `applyResult` in `src/play/customRating.ts`.
 *
 * The client's version also models streak bonuses, a bot discount and a
 * per-category "floor" column. The server keeps the parts that decide a ranked
 * online game (K by phase and height, the milestone floor, the 100–2800 range)
 * and leaves the rest out: there are no bots on the server, and a streak bonus
 * is a product decision the ladder should not silently apply to PvP.
 */
create or replace function public.next_rating(
  p_rating integer,
  p_games_played integer,
  p_opponent integer,
  p_score numeric
)
returns integer
language plpgsql
immutable
as $$
declare
  k numeric;
  expected numeric;
  /* Not `next`: PL/pgSQL reads `return next` as the RETURN NEXT statement and
     rejects it in a scalar function, so the variable needs another name. */
  v_next integer;
  v_floor integer := 0;
  milestone integer;
begin
  if p_score not in (0, 0.5, 1) then
    raise exception 'score must be 0, 0.5 or 1'
      using errcode = '22023';
  end if;

  if p_games_played < 10 then
    k := 80;
  elsif p_games_played < 40 then
    k := 48;
  elsif p_rating < 1800 then
    k := 28;
  elsif p_rating < 2300 then
    k := 20;
  else
    k := 12;
  end if;

  expected := 1.0 / (1.0 + power(10.0, (p_opponent - p_rating)::numeric / 400.0));
  v_next := round(p_rating + k * (p_score - expected))::integer;
  v_next := least(2800, greatest(100, v_next));

  foreach milestone in array array[600, 800, 1000, 1200, 1400, 1600, 1800, 2000] loop
    if greatest(p_rating, v_next) >= milestone then
      v_floor := greatest(v_floor, milestone - 100);
    end if;
  end loop;

  if v_next < v_floor then
    v_next := v_floor;
  end if;

  return v_next;
end;
$$;

/*
 * Applies one result to one player's server record and returns the delta.
 *
 * Called twice by `finish_game`, once per colour. It starts a player at 1200
 * the first time they ever finish a rated online game — there is no
 * client-supplied seed to trust, and placement moves 1200 fast enough (K=80)
 * that ten games settle it.
 */
create or replace function public.record_rated_game(
  p_user uuid,
  p_category text,
  p_opponent integer,
  p_score numeric
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_before integer;
  v_games integer;
  v_peak integer;
  v_history integer[];
  v_after integer;
begin
  if p_category not in ('bullet', 'blitz', 'rapid', 'classical') then
    raise exception 'unknown rating category %', p_category
      using errcode = '22023';
  end if;

  select rating, games_played, peak, history
    into v_before, v_games, v_peak, v_history
    from public.player_ratings
   where user_id = p_user and category = p_category
     for update;

  if not found then
    v_before := 1200;
    v_games := 0;
    v_peak := 1200;
    v_history := '{}'::integer[];
  end if;

  v_after := public.next_rating(v_before, v_games, p_opponent, p_score);

  v_history := v_history || v_after;
  if array_length(v_history, 1) > 14 then
    v_history := v_history[(array_length(v_history, 1) - 13):(array_length(v_history, 1))];
  end if;

  insert into public.player_ratings
    (user_id, category, rating, peak, games_played, delta, history, updated_at)
  values
    (p_user, p_category, v_after, greatest(v_peak, v_after), v_games + 1,
     v_after - v_before, v_history, now())
  on conflict (user_id, category) do update
    set rating = excluded.rating,
        peak = excluded.peak,
        games_played = excluded.games_played,
        delta = excluded.delta,
        history = excluded.history,
        updated_at = now();

  return jsonb_build_object(
    'before', v_before,
    'after', v_after,
    'delta', v_after - v_before
  );
end;
$$;

-- Only `finish_game` calls this. A client that could call it with an arbitrary
-- score would be writing its own Elo again.
revoke all on function public.record_rated_game(uuid, text, integer, numeric)
  from public, anon, authenticated;

-- ------------------------------------------------------------------ the rooms --

/* Seats the caller as White and returns the live game for `p_code`. */
create or replace function public.create_game(
  p_code text,
  p_control text,
  p_initial_ms integer,
  p_increment_ms integer default 0,
  p_rated boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code text;
  v_game public.games;
begin
  if auth.uid() is null then
    raise exception 'create_game requires an authenticated user'
      using errcode = '28000';
  end if;

  v_code := upper(btrim(coalesce(p_code, '')));
  if v_code !~ '^[A-Z0-9]{4,8}$' then
    raise exception 'a room code is 4 to 8 letters or digits'
      using errcode = '22023';
  end if;

  if p_initial_ms is null or p_initial_ms < 0 or p_initial_ms > 86400000 then
    raise exception 'invalid initial clock'
      using errcode = '22023';
  end if;

  if p_increment_ms is null or p_increment_ms < 0 or p_increment_ms > 600000 then
    raise exception 'invalid increment'
      using errcode = '22023';
  end if;

  /* Abandoned rooms: a host that closed the tab never told anyone. They are
     retired here rather than by a cron job the project may not have. */
  update public.games
     set status = 'expired', updated_at = now()
   where (status = 'waiting' and created_at < now() - interval '6 hours')
      or (status = 'playing' and last_move_at < now() - interval '6 hours');

  select *
    into v_game
    from public.games
   where code = v_code
     and status in ('waiting', 'playing')
     for update;

  if found then
    if exists (
      select 1 from public.game_members
       where game_id = v_game.id and user_id = auth.uid()
    ) then
      /* Rejoining the room this player already holds. */
      return v_game.id;
    end if;
    raise exception 'That room code is already in use.'
      using errcode = '23505';
  end if;

  /* `started_at` is left null until the guest takes the second seat: a lobby
     someone waits in for ten minutes is not part of the game. */
  insert into public.games
    (code, control, status, initial_ms, increment_ms, white_ms, black_ms, rated)
  values
    (v_code, left(coalesce(p_control, 'unlimited'), 16), 'waiting',
     p_initial_ms, p_increment_ms, p_initial_ms, p_initial_ms,
     coalesce(p_rated, true))
  returning * into v_game;

  insert into public.game_members (game_id, user_id, color)
  values (v_game.id, auth.uid(), 'w');

  return v_game.id;
end;
$$;

revoke all on function public.create_game(text, text, integer, integer, boolean)
  from public, anon;
grant execute on function public.create_game(text, text, integer, integer, boolean)
  to authenticated;

/* Seats the caller as Black. The only way into an existing room. */
create or replace function public.join_game(p_code text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code text;
  v_game public.games;
  v_seats integer;
begin
  if auth.uid() is null then
    raise exception 'join_game requires an authenticated user'
      using errcode = '28000';
  end if;

  v_code := upper(btrim(coalesce(p_code, '')));
  if v_code !~ '^[A-Z0-9]{4,8}$' then
    raise exception 'a room code is 4 to 8 letters or digits'
      using errcode = '22023';
  end if;

  select *
    into v_game
    from public.games
   where code = v_code
     and status in ('waiting', 'playing')
     for update;

  if not found then
    raise exception 'No room is open with that code.'
      using errcode = 'P0002';
  end if;

  if exists (
    select 1 from public.game_members
     where game_id = v_game.id and user_id = auth.uid()
  ) then
    return v_game.id;
  end if;

  select count(*) into v_seats from public.game_members where game_id = v_game.id;
  if v_seats >= 2 then
    raise exception 'That room is already full.'
      using errcode = '23505';
  end if;

  insert into public.game_members (game_id, user_id, color)
  values (v_game.id, auth.uid(), 'b');

  update public.games
     set status = 'playing',
         started_at = coalesce(started_at, now()),
         last_move_at = now(),
         updated_at = now()
   where id = v_game.id;

  return v_game.id;
end;
$$;

revoke all on function public.join_game(text) from public, anon;
grant execute on function public.join_game(text) to authenticated;

-- ------------------------------------------------------------- the reckoning --

/*
 * Ends a game and pays the rating.
 *
 * Not granted to `authenticated`: the caller is the game-move Edge Function,
 * which reaches it with the service role after it has validated the move that
 * ended the game. A client can therefore *ask* to resign, but it cannot assert
 * a result.
 *
 * Idempotent: a retried request after a timeout finds the game finished and
 * returns the recorded outcome instead of paying twice.
 */
create or replace function public.finish_game(
  p_game_id uuid,
  p_result text,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_game public.games;
  v_white uuid;
  v_black uuid;
  v_category text;
  v_white_score numeric;
  v_black_score numeric;
  v_white_move jsonb;
  v_black_move jsonb;
  v_white_before integer;
  v_black_before integer;
begin
  if p_result not in ('1-0', '0-1', '1/2-1/2') then
    raise exception 'result must be 1-0, 0-1 or 1/2-1/2'
      using errcode = '22023';
  end if;

  select * into v_game from public.games where id = p_game_id for update;
  if not found then
    raise exception 'No such game.'
      using errcode = 'P0002';
  end if;

  if v_game.status = 'finished' then
    select
        jsonb_build_object('result', result, 'reason', reason,
                           'white', jsonb_build_object(
                             'before', white_rating_before,
                             'after', white_rating_after,
                             'delta', coalesce(white_rating_after, white_rating_before)
                                      - coalesce(white_rating_before, white_rating_after)),
                           'black', jsonb_build_object(
                             'before', black_rating_before,
                             'after', black_rating_after,
                             'delta', coalesce(black_rating_after, black_rating_before)
                                      - coalesce(black_rating_before, black_rating_after)))
      into v_white_move
      from public.game_history
     where game_id = p_game_id;
    return coalesce(v_white_move, jsonb_build_object('result', v_game.result));
  end if;

  select
      max(user_id) filter (where color = 'w'),
      max(user_id) filter (where color = 'b')
    into v_white, v_black
    from public.game_members
   where game_id = p_game_id;

  v_category := public.rating_category(v_game.initial_ms);

  v_white_score := case p_result when '1-0' then 1 when '0-1' then 0 else 0.5 end;
  v_black_score := 1 - v_white_score;

  if v_game.rated and v_white is not null and v_black is not null then
    v_white_before := coalesce(
      (select rating from public.player_ratings
        where user_id = v_white and category = v_category), 1200);
    v_black_before := coalesce(
      (select rating from public.player_ratings
        where user_id = v_black and category = v_category), 1200);

    v_white_move := public.record_rated_game(
      v_white, v_category, v_black_before, v_white_score);
    v_black_move := public.record_rated_game(
      v_black, v_category, v_white_before, v_black_score);

    perform public.refresh_public_ratings(v_white);
    perform public.refresh_public_ratings(v_black);
  else
    v_white_move := jsonb_build_object('before', null, 'after', null, 'delta', 0);
    v_black_move := jsonb_build_object('before', null, 'after', null, 'delta', 0);
  end if;

  update public.games
     set status = 'finished',
         result = p_result,
         reason = left(coalesce(p_reason, 'finished'), 40),
         updated_at = now()
   where id = p_game_id;

  insert into public.game_history
    (game_id, code, control, result, reason, white_user, black_user,
     white_rating_before, black_rating_before,
     white_rating_after, black_rating_after, rated, finished_at)
  values
    (p_game_id, v_game.code, v_game.control, p_result, left(coalesce(p_reason, 'finished'), 40),
     v_white, v_black,
     (v_white_move ->> 'before')::integer, (v_black_move ->> 'before')::integer,
     (v_white_move ->> 'after')::integer, (v_black_move ->> 'after')::integer,
     v_game.rated, now())
  on conflict (game_id) do nothing;

  return jsonb_build_object(
    'result', p_result,
    'reason', coalesce(p_reason, 'finished'),
    'white', v_white_move,
    'black', v_black_move
  );
end;
$$;

revoke all on function public.finish_game(uuid, text, text)
  from public, anon, authenticated;

-- The Edge Function is the only caller, and it uses the service role. If this
-- project ever runs a separate function role, grant execute there instead.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.finish_game(uuid, text, text) to service_role';
    execute 'grant execute on function public.record_rated_game(uuid, text, integer, numeric) to service_role';
    execute 'grant execute on function public.refresh_public_ratings(uuid) to service_role';
  end if;
end;
$$;
