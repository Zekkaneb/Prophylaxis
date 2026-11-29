-- Two more things a ranked row shows: the player's picture, and the shape of
-- their recent rating.
--
-- `avatar` is the same 256px JPEG data URL the local profile keeps (a few KB), so
-- a row can render a face instead of initials. The `*_history` columns are the
-- last handful of ratings in that category, oldest first, as JSON — enough for a
-- sparkline and nothing more. Both are nullable: a player who has never played a
-- category has no history, and a player with no picture keeps their initials.

alter table public.profiles
  add column if not exists avatar text,
  add column if not exists bullet_history jsonb,
  add column if not exists blitz_history jsonb,
  add column if not exists rapid_history jsonb,
  add column if not exists classical_history jsonb;
