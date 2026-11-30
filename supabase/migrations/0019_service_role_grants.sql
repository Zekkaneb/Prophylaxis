-- The Edge Functions speak to PostgREST as `service_role`, and on this project
-- that role holds no privileges on the game tables.
--
-- 0014 revokes `games` and `game_members` from `anon` and `authenticated` and
-- hands a SELECT back to `authenticated`. It never mentions `service_role`,
-- because Supabase normally grants every new table in `public` to that role.
-- Here it did not, so `game-move`'s first read —
--
--   select * from public.games where id = <game>
--
-- answered 42501 "permission denied for table games". The function turned that
-- error into "Unknown game.", and every move on every board was refused before
-- the seat or turn check was ever reached. The row was there; the function
-- could not see it. (Checked directly: `set role service_role; select count(*)
-- from public.games;` is refused on this project.)
--
-- Least privilege — exactly the statements the function runs, nothing more:
--
--   * `games`: read the row before the move, compare-and-set it after;
--   * `game_members`: read both seats.
--
-- `finish_game`, `record_rated_game` and `consume_rate_limit` are SECURITY
-- DEFINER and were granted EXECUTE when they were created, so they need no
-- table privileges of their own.
--
-- Safe to run more than once.

grant usage on schema public to service_role;

grant select, update on public.games to service_role;
grant select on public.game_members to service_role;
