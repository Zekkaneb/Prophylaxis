-- Private Realtime rooms.
--
-- A `pvp:<code>` channel used to be public: any client holding the publishable
-- key could subscribe to a code it guessed or overheard and send `resign`,
-- `state` or `move` packets into someone else's game. The channel name was the
-- only secret, and it is printed on screen.
--
-- Making the channel private moves the decision into Postgres: Realtime asks a
-- row-level policy on `realtime.messages` for every subscribe and every send,
-- and the policy answers from `game_members` — a table only the two seated
-- accounts appear in.
--
-- The room itself also becomes a database row here, because a policy needs
-- something to check before the first move exists. `games` holds the live
-- state (position, clocks, turn), `game_members` holds the two seats.
--
-- Safe to run more than once.

-- --------------------------------------------------------------------- games --

create table if not exists public.games (
  id uuid primary key default gen_random_uuid(),
  code text not null check (code ~ '^[A-Z0-9]{4,8}$'),
  -- The preset id the lobby picked ("5+0", "unlimited").
  control text not null check (char_length(control) between 1 and 16),
  status text not null default 'waiting'
    check (status in ('waiting', 'playing', 'finished', 'expired')),
  -- The authoritative position. Only the game-move function writes it.
  fen text not null default 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  sans text[] not null default '{}'::text[],
  turn text not null default 'w' check (turn in ('w', 'b')),
  initial_ms integer not null default 0 check (initial_ms between 0 and 86400000),
  increment_ms integer not null default 0 check (increment_ms between 0 and 600000),
  white_ms integer not null default 0 check (white_ms >= 0),
  black_ms integer not null default 0 check (black_ms >= 0),
  rated boolean not null default true,
  result text check (result in ('1-0', '0-1', '1/2-1/2')),
  reason text,
  started_at timestamptz,
  last_move_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

/* One live room per code. A finished game keeps its code as history, so a new
   room can reuse it without deleting the old record. */
create unique index if not exists games_live_code_idx
  on public.games (code)
  where status in ('waiting', 'playing');

create index if not exists games_status_idx on public.games (status, created_at);

create table if not exists public.game_members (
  game_id uuid not null references public.games (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  color text not null check (color in ('w', 'b')),
  joined_at timestamptz not null default now(),
  primary key (game_id, user_id),
  unique (game_id, color)
);

create index if not exists game_members_user_idx on public.game_members (user_id);

alter table public.games enable row level security;
alter table public.game_members enable row level security;

/*
 * Membership is asked through a SECURITY DEFINER function rather than a
 * subquery in the policy: a policy on `game_members` that itself selects from
 * `game_members` recurses until Postgres gives up.
 */
create or replace function public.can_see_game(p_game uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.game_members m
     where m.game_id = p_game
       and m.user_id = auth.uid()
  );
$$;

revoke all on function public.can_see_game(uuid) from public, anon;
grant execute on function public.can_see_game(uuid) to authenticated;

drop policy if exists "games are visible to their two players" on public.games;
create policy "games are visible to their two players"
  on public.games
  for select
  to authenticated
  using (public.can_see_game(id));

drop policy if exists "seats are visible to their two players" on public.game_members;
create policy "seats are visible to their two players"
  on public.game_members
  for select
  to authenticated
  using (public.can_see_game(game_id));

-- Clients read the room; every write goes through a function or the Edge
-- Function's service role.
revoke all on public.games from anon, authenticated;
grant select on public.games to authenticated;

revoke all on public.game_members from anon, authenticated;
grant select on public.game_members to authenticated;

-- --------------------------------------------------------- channel membership --

/*
 * True when the caller is seated in the room whose channel is `p_topic`.
 *
 * The topic is the channel name the clients subscribe to (`pvp:ABC123`), so the
 * policy never has to trust a payload: the row says who may be there.
 */
create or replace function public.is_game_member(p_topic text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.game_members m
      join public.games g on g.id = m.game_id
     where m.user_id = auth.uid()
       and p_topic = 'pvp:' || g.code
       and g.status <> 'expired'
  );
$$;

revoke all on function public.is_game_member(text) from public, anon;
grant execute on function public.is_game_member(text) to authenticated;

/*
 * Realtime authorization.
 *
 * `realtime.messages` is owned by the internal `supabase_realtime_admin` role
 * and RLS is already enabled on it by Supabase. That means this file must not
 * try to turn RLS on:
 *
 *   alter table realtime.messages enable row level security;
 *   -- 42501: must be owner of table messages
 *
 * Postgres checks ownership before it checks whether the setting would change,
 * the statement aborts the transaction, and every statement after it is skipped
 * — including the policies, so nothing in this file gets written. supautils lets
 * the `postgres` role run create/drop policy on this one table without owning
 * it, so policy statements are all that is needed here.
 *
 * The policies live in a DO block so the file also runs on a project where the
 * Realtime schema is not exposed (it raises a notice instead of failing). On a
 * normal Supabase project they apply, and from then on a private channel is only
 * readable/writable by its two seated players.
 *
 * `realtime.topic()` is the channel name the connection is acting on.
 */
do $$
begin
  if to_regclass('realtime.messages') is null then
    raise notice 'realtime.messages not found: enable Realtime and run 0014 again in the Supabase SQL editor';
    return;
  end if;

  /* Read the catalogue instead of setting it: ALTER would be refused above. */
  if not (select c.relrowsecurity from pg_class c where c.oid = 'realtime.messages'::regclass) then
    raise warning 'realtime.messages has row level security disabled: private rooms are not enforced';
  end if;

  drop policy if exists "game members receive their room" on realtime.messages;
  create policy "game members receive their room"
    on realtime.messages
    for select
    to authenticated
    using (public.is_game_member(realtime.topic()));

  drop policy if exists "game members send to their room" on realtime.messages;
  create policy "game members send to their room"
    on realtime.messages
    for insert
    to authenticated
    with check (public.is_game_member(realtime.topic()));
end;
$$;

-- The old public rooms are gone: clients are switched to private channels in
-- `src/play/pvpOnline.ts`. Nothing else subscribes to `pvp:*`.
