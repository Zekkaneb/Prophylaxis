-- Online play: a public profile per player, a friends list, and the queue that
-- quick pair matches two strangers with.
--
-- The existing PvP rooms are ephemeral Realtime channels (`pvp:<code>`), so a
-- room never needed a table. Matchmaking does: two browsers that have never met
-- need one shared place to find each other, and the pairing itself has to be
-- atomic or two players can both claim the same opponent.
--
-- Reference data is untouched: `sync_rows` keeps the private per-device data
-- and these three tables hold only what another player is allowed to see.

-- ---------------------------------------------------------------- profiles --
-- The name, rating and flag a stranger sees. `auth.users.user_metadata` cannot
-- serve this: a client may only read its own user row.

create table if not exists public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default 'Player',
  elo integer not null default 1200,
  -- ISO 3166-1 alpha-2, lower case. Null means "no flag chosen".
  country text,
  updated_at timestamptz not null default now()
);

create index if not exists profiles_display_name_idx
  on public.profiles (lower(display_name));

alter table public.profiles enable row level security;

-- Friend search and opponent nameplates both need to read other players.
drop policy if exists "profiles are readable by signed-in players" on public.profiles;
create policy "profiles are readable by signed-in players"
  on public.profiles
  for select
  to authenticated
  using (true);

drop policy if exists "players write only their own profile" on public.profiles;
create policy "players write only their own profile"
  on public.profiles
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- ------------------------------------------------------------- friendships --
-- One row per pair. `pending` until the addressee accepts; either player can
-- delete the row, which is both "decline" and "unfriend".

create table if not exists public.friendships (
  id uuid primary key default gen_random_uuid(),
  requester uuid not null references auth.users (id) on delete cascade,
  addressee uuid not null references auth.users (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  constraint friendships_not_self check (requester <> addressee)
);

-- A pair can only be asked once, whichever direction it was asked in.
create unique index if not exists friendships_pair_idx
  on public.friendships (
    least(requester, addressee),
    greatest(requester, addressee)
  );

alter table public.friendships enable row level security;

drop policy if exists "friendships are visible to their two players" on public.friendships;
create policy "friendships are visible to their two players"
  on public.friendships
  for select
  to authenticated
  using (auth.uid() = requester or auth.uid() = addressee);

-- A request always starts pending, from the caller, never from the server side.
drop policy if exists "players ask for their own friendships" on public.friendships;
create policy "players ask for their own friendships"
  on public.friendships
  for insert
  to authenticated
  with check (auth.uid() = requester and status = 'pending');

-- Only the person who was asked can answer.
drop policy if exists "the addressee answers a request" on public.friendships;
create policy "the addressee answers a request"
  on public.friendships
  for update
  to authenticated
  using (auth.uid() = addressee)
  with check (auth.uid() = addressee);

drop policy if exists "either player can end it" on public.friendships;
create policy "either player can end it"
  on public.friendships
  for delete
  to authenticated
  using (auth.uid() = requester or auth.uid() = addressee);

-- -------------------------------------------------------------- matchmaking --
-- One row per waiting player: the room code they are sitting in, the clock they
-- want, and the identity the other side should see.

create table if not exists public.match_queue (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  code text not null,
  control text not null,
  identity jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists match_queue_control_idx
  on public.match_queue (control, created_at);

alter table public.match_queue enable row level security;

-- A player may see and withdraw only their own row; pairing reads other rows
-- through the function below, which runs as its owner.
drop policy if exists "a player sees their own queue row" on public.match_queue;
create policy "a player sees their own queue row"
  on public.match_queue
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "a player withdraws their own queue row" on public.match_queue;
create policy "a player withdraws their own queue row"
  on public.match_queue
  for delete
  to authenticated
  using (auth.uid() = user_id);

/*
 * Pair me with the longest-waiting player on the same clock, or queue me.
 *
 * Whoever arrives second becomes the guest and is handed the first player's
 * room code; the first player is already sitting in that room, so the presence
 * they were waiting for appears the moment the guest joins. `for update skip
 * locked` makes the claim atomic: two arrivals cannot take the same opponent.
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

  -- Nobody came back for these: a row left over from a closed tab is not a
  -- partner, and matching against it would drop a player into an empty room.
  delete from public.match_queue
  where created_at < now() - interval '2 minutes';

  -- Re-queueing replaces the previous attempt rather than failing on the
  -- one-row-per-player constraint.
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

create or replace function public.cancel_match()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.match_queue where user_id = auth.uid();
$$;

revoke all on function public.find_match(text, jsonb) from public, anon;
grant execute on function public.find_match(text, jsonb) to authenticated;
revoke all on function public.cancel_match() from public, anon;
grant execute on function public.cancel_match() to authenticated;

-- ---------------------------------------------------------------- grants ----
-- Row-level security narrows access; it never grants it. A table made in the
-- SQL editor does not always inherit the project's default privileges, so the
-- grants are spelled out here rather than assumed. `0008_online_play_grants.sql`
-- carries the same statements for a database that already ran this file.

grant usage on schema public to authenticated;

grant select, insert, update, delete on public.profiles to authenticated;
grant select, insert, update, delete on public.friendships to authenticated;
grant select, delete on public.match_queue to authenticated;

grant execute on function public.find_match(text, jsonb) to authenticated;
grant execute on function public.cancel_match() to authenticated;
