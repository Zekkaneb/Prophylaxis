-- The friends tables exist but signed-in players cannot touch them.
--
-- Creating a table in the SQL editor does not always inherit the project's
-- default privileges (it depends on which role created it), and a row-level
-- security policy only ever *narrows* access — it never grants it. Without the
-- table grants below every request fails with
-- "permission denied for table friendships", before RLS is even consulted.
--
-- Safe to run more than once.

grant usage on schema public to authenticated;

-- profiles: read every player, write only your own row (the policy does that).
grant select, insert, update, delete on public.profiles to authenticated;

-- friendships: the policy limits every statement to the two players involved.
grant select, insert, update, delete on public.friendships to authenticated;

-- match_queue: a player may read and withdraw their own row. Rows are only
-- ever created by find_match, which runs as its owner.
grant select, delete on public.match_queue to authenticated;

-- Pairing runs inside the function, so execute is all a client needs.
grant execute on function public.find_match(text, jsonb) to authenticated;
grant execute on function public.cancel_match() to authenticated;
