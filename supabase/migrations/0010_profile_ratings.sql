-- Per-category ratings on the public profile.
--
-- The leaderboard ranks by one time control at a time, and a single headline
-- `elo` cannot answer "who is the best rapid player". Each column is the
-- player's own rating for that category, published from their local rating
-- rows; null means they have not played it yet, which is also how the board
-- knows to leave them out of that filter.

alter table public.profiles
  add column if not exists bullet integer,
  add column if not exists blitz integer,
  add column if not exists rapid integer,
  add column if not exists classical integer;

-- One index per ranked column: the board is always "order by <category> desc".
create index if not exists profiles_bullet_idx on public.profiles (bullet desc nulls last);
create index if not exists profiles_blitz_idx on public.profiles (blitz desc nulls last);
create index if not exists profiles_rapid_idx on public.profiles (rapid desc nulls last);
create index if not exists profiles_classical_idx on public.profiles (classical desc nulls last);
