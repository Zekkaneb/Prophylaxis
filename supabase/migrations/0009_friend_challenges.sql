-- Challenging a friend: one row per invitation, carrying the room code the
-- challenger is already sitting in.
--
-- The room itself stays an ephemeral Realtime channel; the row is only the
-- knock on the door, so a friend who was on another screen (or reloaded) still
-- finds the invitation waiting. Clients poll it — no Realtime publication needs
-- to change for this to work.

-- A public "joined on" date, so a profile card can say something true about it.
alter table public.profiles
  add column if not exists created_at timestamptz not null default now();

create table if not exists public.friend_challenges (
  id uuid primary key default gen_random_uuid(),
  -- The room the challenger is waiting in.
  code text not null,
  from_user uuid not null references auth.users (id) on delete cascade,
  to_user uuid not null references auth.users (id) on delete cascade,
  -- The clock preset id ("5+0", "unlimited"), so both sides open the same one.
  control text not null,
  created_at timestamptz not null default now(),
  constraint friend_challenges_not_self check (from_user <> to_user)
);

create index if not exists friend_challenges_to_idx
  on public.friend_challenges (to_user, created_at desc);

alter table public.friend_challenges enable row level security;

drop policy if exists "a challenge is visible to its two players" on public.friend_challenges;
create policy "a challenge is visible to its two players"
  on public.friend_challenges
  for select
  to authenticated
  using (auth.uid() = from_user or auth.uid() = to_user);

drop policy if exists "players send their own challenges" on public.friend_challenges;
create policy "players send their own challenges"
  on public.friend_challenges
  for insert
  to authenticated
  with check (auth.uid() = from_user);

-- Accepting, declining and withdrawing are all the same delete.
drop policy if exists "either player clears a challenge" on public.friend_challenges;
create policy "either player clears a challenge"
  on public.friend_challenges
  for delete
  to authenticated
  using (auth.uid() = from_user or auth.uid() = to_user);

grant select, insert, delete on public.friend_challenges to authenticated;
