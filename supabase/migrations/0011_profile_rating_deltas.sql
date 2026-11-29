-- The last change each category's rating took, per player.
--
-- The leaderboard prints a movement column (▲12 / ▼4) beside the rating, and
-- the movement has to come from the server with the row: it is the change the
-- player's most recent rated game made, not a difference this client can work
-- out from a single snapshot.
--
-- Null means "never rated in this category", which also keeps a player out of
-- that filter's board. Zero is a real value: a rated draw against an equal
-- opponent.

alter table public.profiles
  add column if not exists bullet_delta integer,
  add column if not exists blitz_delta integer,
  add column if not exists rapid_delta integer,
  add column if not exists classical_delta integer;
