-- Closing the client's direct write path into the public tables.
--
-- Until now `profiles` was writable by its owner with a plain PostgREST upsert,
-- which also meant its rating columns were writable: a signed-in player could
-- `PATCH /rest/v1/profiles?user_id=eq.<uid>` with `{"rapid":3000,"elo":3000}`
-- and sit on top of the leaderboard. The same is true of `friendships.status`:
-- the addressee could set it to anything, and the pair index let a client forge
-- a row in the other direction.
--
-- This migration makes the public rows server-owned:
--
--   * clients keep SELECT on `profiles` (friend search and nameplates need it)
--     but lose INSERT/UPDATE/DELETE;
--   * a `publish_profile` RPC writes the three fields a player controls (name,
--     flag, picture) and copies every rating from `player_ratings`, a table only
--     the server writes;
--   * `friendships.status` becomes RPC-only (`accept_friend_request`);
--   * every free-form column gets a length/size cap, and `push_sync_rows` stops
--     accepting rows that would inflate the database.
--
-- Safe to run more than once.

-- ------------------------------------------------------- server-side ratings --
-- The ladder the server keeps. Nothing in this table is written by a client;
-- `record_rated_game` (0015, called by the game-move Edge Function after a
-- finished game) and the initial placement below are its only writers.

create table if not exists public.player_ratings (
  user_id uuid not null references auth.users (id) on delete cascade,
  category text not null check (category in ('bullet', 'blitz', 'rapid', 'classical')),
  rating integer not null check (rating between 100 and 2800),
  peak integer not null default 1200 check (peak between 100 and 2800),
  games_played integer not null default 0 check (games_played >= 0),
  delta integer check (delta between -500 and 500),
  history integer[] not null default '{}'::integer[],
  updated_at timestamptz not null default now(),
  primary key (user_id, category)
);

alter table public.player_ratings enable row level security;

drop policy if exists "ratings are readable by signed-in players" on public.player_ratings;
create policy "ratings are readable by signed-in players"
  on public.player_ratings
  for select
  to authenticated
  using (true);

-- Row-level security narrows access; it never grants it, and it never takes a
-- write permission away either. Revoke first, then grant the one verb a client
-- needs.
revoke all on public.player_ratings from anon, authenticated;
grant select on public.player_ratings to authenticated;

-- ------------------------------------------------------------------ profiles --
-- Clean up values the new constraints would reject, then lock the table down.

update public.profiles
   set display_name = left(btrim(regexp_replace(display_name, '\s+', ' ', 'g')), 32)
 where display_name is null
    or char_length(display_name) > 32
    or display_name <> btrim(display_name)
    or display_name ~ '\s{2,}';

update public.profiles set display_name = 'Player' where display_name = '' or display_name is null;
update public.profiles set country = lower(country) where country is not null;
update public.profiles set country = null where country is not null and country !~ '^[a-z]{2}$';

update public.profiles set elo = least(2800, greatest(100, elo)) where elo is not null;
update public.profiles set bullet = least(2800, greatest(100, bullet)) where bullet is not null;
update public.profiles set blitz = least(2800, greatest(100, blitz)) where blitz is not null;
update public.profiles set rapid = least(2800, greatest(100, rapid)) where rapid is not null;
update public.profiles set classical = least(2800, greatest(100, classical)) where classical is not null;

/* A trend is a short list of numbers; anything else is a payload, not a chart. */
create or replace function public.is_rating_history(value jsonb)
returns boolean
language sql
immutable
as $$
  select case
    when value is null then true
    when jsonb_typeof(value) <> 'array' then false
    else
      jsonb_array_length(value) <= 32
      and not exists (
        select 1 from jsonb_array_elements(value) as point
         where jsonb_typeof(point) <> 'number'
      )
  end;
$$;

alter table public.profiles drop constraint if exists profiles_display_name_len;
alter table public.profiles
  add constraint profiles_display_name_len
  check (char_length(display_name) between 1 and 32);

alter table public.profiles drop constraint if exists profiles_country_fmt;
alter table public.profiles
  add constraint profiles_country_fmt
  check (country is null or country ~ '^[a-z]{2}$');

alter table public.profiles drop constraint if exists profiles_rating_range;
alter table public.profiles
  add constraint profiles_rating_range
  check (
    (elo is null or elo between 100 and 2800)
    and (bullet is null or bullet between 100 and 2800)
    and (blitz is null or blitz between 100 and 2800)
    and (rapid is null or rapid between 100 and 2800)
    and (classical is null or classical between 100 and 2800)
  );

alter table public.profiles drop constraint if exists profiles_delta_range;
alter table public.profiles
  add constraint profiles_delta_range
  check (
    (bullet_delta is null or bullet_delta between -500 and 500)
    and (blitz_delta is null or blitz_delta between -500 and 500)
    and (rapid_delta is null or rapid_delta between -500 and 500)
    and (classical_delta is null or classical_delta between -500 and 500)
  );

alter table public.profiles drop constraint if exists profiles_history_shape;
alter table public.profiles
  add constraint profiles_history_shape
  check (
    public.is_rating_history(bullet_history)
    and public.is_rating_history(blitz_history)
    and public.is_rating_history(rapid_history)
    and public.is_rating_history(classical_history)
  );

-- The picture is capped generously here so the pre-Storage data URLs still
-- load; 0016 strips them and tightens this to a bucket URL.
alter table public.profiles drop constraint if exists profiles_avatar_len;
alter table public.profiles
  add constraint profiles_avatar_len
  check (avatar is null or char_length(avatar) <= 512000);

drop policy if exists "players write only their own profile" on public.profiles;
revoke insert, update, delete on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;

/*
 * Copies the server's rating record onto the public row.
 *
 * Kept separate from `publish_profile` because a finished game also refreshes
 * it, and because that path has no `auth.uid()` (the Edge Function runs as the
 * service role). `player_ratings` is the only input, so the numbers a
 * leaderboard shows can never come from a request body.
 */
create or replace function public.refresh_public_ratings(p_user uuid)
returns void
language sql
security definer
set search_path = public
as $$
  with agg as (
    select
      coalesce(jsonb_object_agg(category, rating), '{}'::jsonb) as ratings,
      coalesce(jsonb_object_agg(category, coalesce(delta, 0)), '{}'::jsonb) as deltas,
      coalesce(jsonb_object_agg(category, to_jsonb(history)), '{}'::jsonb) as histories
    from public.player_ratings
    where user_id = p_user
  )
  update public.profiles p
     set bullet = (agg.ratings ->> 'bullet')::integer,
         blitz = (agg.ratings ->> 'blitz')::integer,
         rapid = (agg.ratings ->> 'rapid')::integer,
         classical = (agg.ratings ->> 'classical')::integer,
         bullet_delta = (agg.deltas ->> 'bullet')::integer,
         blitz_delta = (agg.deltas ->> 'blitz')::integer,
         rapid_delta = (agg.deltas ->> 'rapid')::integer,
         classical_delta = (agg.deltas ->> 'classical')::integer,
         bullet_history = agg.histories -> 'bullet',
         blitz_history = agg.histories -> 'blitz',
         rapid_history = agg.histories -> 'rapid',
         classical_history = agg.histories -> 'classical',
         /* The headline number is the best server rating, never a typed one. */
         elo = coalesce(
           (select max(value::integer) from jsonb_each_text(agg.ratings) as entry(key, value)),
           1200
         ),
         updated_at = now()
    from agg
   where p.user_id = p_user;
$$;

revoke all on function public.refresh_public_ratings(uuid) from public, anon, authenticated;

/*
 * The one write a player may make to their public row.
 *
 * Only name, flag and picture are taken from the arguments. Ratings are copied
 * from `player_ratings` afterwards, so passing `p_avatar`/`p_display_name` is
 * the whole surface an attacker has — and both are clamped here, not in the
 * client.
 */
create or replace function public.publish_profile(
  p_display_name text,
  p_country text default null,
  p_avatar text default null
)
returns public.profiles
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
  v_country text;
  v_avatar text;
  v_row public.profiles;
begin
  if auth.uid() is null then
    raise exception 'publish_profile requires an authenticated user'
      using errcode = '28000';
  end if;

  v_name := left(btrim(regexp_replace(coalesce(p_display_name, ''), '\s+', ' ', 'g')), 32);
  if v_name = '' then
    v_name := 'Player';
  end if;

  v_country := nullif(lower(btrim(coalesce(p_country, ''))), '');
  if v_country is not null and v_country !~ '^[a-z]{2}$' then
    v_country := null;
  end if;

  /* Only a file this project's bucket serves. A data URL here is exactly the
     thing the PFP finding was about, so it is dropped rather than stored. */
  v_avatar := nullif(btrim(coalesce(p_avatar, '')), '');
  if v_avatar is not null
     and v_avatar !~ '^https://[a-z0-9.-]+/storage/v1/object/public/avatars/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|webp)$'
  then
    v_avatar := null;
  end if;

  insert into public.profiles (user_id, display_name, country, avatar, updated_at)
  values (auth.uid(), v_name, v_country, v_avatar, now())
  on conflict (user_id) do update
    set display_name = excluded.display_name,
        country = excluded.country,
        avatar = excluded.avatar,
        updated_at = now()
  returning * into v_row;

  perform public.refresh_public_ratings(auth.uid());

  select * into v_row from public.profiles where user_id = auth.uid();
  return v_row;
end;
$$;

revoke all on function public.publish_profile(text, text, text) from public, anon;
grant execute on function public.publish_profile(text, text, text) to authenticated;

-- --------------------------------------------------------------- friendships --
-- A request is still inserted by its requester (the policy pins
-- `requester = auth.uid()` and `status = 'pending'`), but the answer is no longer
-- a free-form UPDATE: only "accept my pending request" exists, as a function.

revoke update on public.friendships from anon, authenticated;
drop policy if exists "the addressee answers a request" on public.friendships;

create or replace function public.accept_friend_request(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'accept_friend_request requires an authenticated user'
      using errcode = '28000';
  end if;

  update public.friendships
     set status = 'accepted',
         responded_at = now()
   where id = p_id
     and addressee = auth.uid()
     and status = 'pending';

  if not found then
    raise exception 'No pending request for this player'
      using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.accept_friend_request(uuid) from public, anon;
grant execute on function public.accept_friend_request(uuid) to authenticated;

-- --------------------------------------------------------- friend challenges --
-- A challenge may only be sent to an accepted friend. Without this, any
-- signed-in account could post a room knock to any uuid it could guess and the
-- victim's lobby would offer to join it.

alter table public.friend_challenges drop constraint if exists friend_challenges_code_fmt;
alter table public.friend_challenges
  add constraint friend_challenges_code_fmt
  check (code ~ '^[A-Z0-9]{4,8}$') not valid;

alter table public.friend_challenges drop constraint if exists friend_challenges_control_len;
alter table public.friend_challenges
  add constraint friend_challenges_control_len
  check (char_length(control) between 1 and 16) not valid;

drop policy if exists "players send their own challenges" on public.friend_challenges;
create policy "players send their own challenges"
  on public.friend_challenges
  for insert
  to authenticated
  with check (
    auth.uid() = from_user
    and exists (
      select 1
        from public.friendships f
       where f.status = 'accepted'
         and (
           (f.requester = auth.uid() and f.addressee = to_user)
           or (f.addressee = auth.uid() and f.requester = to_user)
         )
    )
  );

-- ---------------------------------------------------------------- matchmaking --
-- A room code is six characters from a fixed alphabet, and the identity blob is
-- the small card the other seat sees — not a place to park a megabyte.

alter table public.match_queue drop constraint if exists match_queue_code_fmt;
alter table public.match_queue
  add constraint match_queue_code_fmt
  check (code ~ '^[A-Z0-9]{4,8}$') not valid;

alter table public.match_queue drop constraint if exists match_queue_control_len;
alter table public.match_queue
  add constraint match_queue_control_len
  check (char_length(control) between 1 and 16) not valid;

alter table public.match_queue drop constraint if exists match_queue_identity_size;
alter table public.match_queue
  add constraint match_queue_identity_size
  check (octet_length(identity::text) <= 4096) not valid;

-- ------------------------------------------------------------------ sync_rows --
-- The synced payload is a Dexie row, and some of them (a PGN course) are large.
-- The caps below are well above anything the app writes and well below "fill
-- the database from one tab". NOT VALID: an existing oversized row must not
-- make this migration fail, but every new write is checked.

alter table public.sync_rows drop constraint if exists sync_rows_row_id_len;
alter table public.sync_rows
  add constraint sync_rows_row_id_len
  check (char_length(row_id) between 1 and 200) not valid;

alter table public.sync_rows drop constraint if exists sync_rows_payload_size;
alter table public.sync_rows
  add constraint sync_rows_payload_size
  check (octet_length(payload::text) <= 524288) not valid;

/*
 * Same cursor-aware push as 0002, with three additions:
 *
 *   * a bad row is dropped instead of failing the whole batch;
 *   * a null `updated_at` no longer makes the whole statement violate NOT NULL
 *     (it used to produce a NULL timestamp);
 *   * one push carries at most 500 rows and each payload at most 512 KiB.
 */
create or replace function public.push_sync_rows(p_rows jsonb)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  touched integer;
  total integer;
begin
  if auth.uid() is null then
    raise exception 'push_sync_rows requires an authenticated user'
      using errcode = '28000';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows must be a JSON array'
      using errcode = '22023';
  end if;

  total := jsonb_array_length(p_rows);
  if total > 500 then
    raise exception 'push_sync_rows accepts at most 500 rows per call (got %)', total
      using errcode = '22023';
  end if;

  with incoming as (
    select
      auth.uid() as user_id,
      r.table_name,
      r.row_id,
      coalesce(r.payload, '{}'::jsonb) as payload,
      /* Device clocks drift and are not trusted. Clamp to a small window so one
         wrong clock cannot freeze a row's future for every other device. */
      least(
        greatest(coalesce(r.updated_at, now()), now() - interval '1 day'),
        now() + interval '5 minutes'
      ) as updated_at,
      coalesce(r.deleted, false) as deleted
    from jsonb_to_recordset(p_rows) as r(
      table_name text,
      row_id text,
      payload jsonb,
      updated_at timestamptz,
      deleted boolean
    )
    where r.table_name in (
        'pgn_courses',
        'custom_lessons',
        'line_progress',
        'lesson_progress',
        'saved_reviews',
        'played_games',
        'active_game',
        'puzzle_sets',
        'puzzle_cycles',
        'puzzle_attempts',
        'woodpecker_sets',
        'prefs',
        'user_ratings',
        'user_titles'
      )
      and r.row_id is not null
      and char_length(r.row_id) between 1 and 200
      and octet_length(coalesce(r.payload, '{}'::jsonb)::text) <= 524288
  ),
  upserted as (
    insert into public.sync_rows
      (user_id, table_name, row_id, payload, updated_at, updated_seq, deleted)
    select
      user_id, table_name, row_id, payload, updated_at,
      nextval('public.sync_rows_seq'), deleted
    from incoming
    on conflict (user_id, table_name, row_id) do update
      set payload = excluded.payload,
          updated_at = excluded.updated_at,
          deleted = excluded.deleted,
          updated_seq = nextval('public.sync_rows_seq')
      -- The whole point of the guard: an older write loses, quietly.
      where excluded.updated_at > sync_rows.updated_at
    returning 1
  )
  select count(*) into touched from upserted;

  return touched;
end;
$$;

revoke all on function public.push_sync_rows(jsonb) from public, anon;
grant execute on function public.push_sync_rows(jsonb) to authenticated;
