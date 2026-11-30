/*
 * Retiring a room nobody ever played in.
 *
 * Until now a room only stopped being live when `create_game` next ran its
 * six-hour sweep, so every abandoned room stayed `waiting`/`playing` and any
 * list of live games filled up with rooms nobody was in. `expired` is already
 * the state the sweep uses and the state the live-code index ignores, so the
 * same value serves here: the row stays for history, the room stops being live.
 *
 * Only a room that is still *waiting* can be retired from here. That is the
 * one with nothing at stake — its host is leaving a code nobody took. A game
 * that was under way is not retired: walking out of a live game is a forfeit,
 * and the result has to be written by `game-move` through `finish_game`, the
 * only thing allowed to touch a result or a rating. Letting this function
 * expire a `playing` row would hand every seated client a way out of a rated
 * loss, which is exactly what a forfeit is for. The function therefore reports
 * `false` for a live game and changes nothing; the client asks `game-move`
 * instead.
 *
 * Nothing here is recorded either way: an empty room has no result.
 *
 * Safe to run more than once (it replaces the earlier version of the function
 * if that one was already installed).
 */
create or replace function public.abandon_game(p_game_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_retired boolean;
begin
  if auth.uid() is null then
    raise exception 'sign in to leave a room' using errcode = '42501';
  end if;

  if not public.can_see_game(p_game_id) then
    raise exception 'not a seat in that game' using errcode = '42501';
  end if;

  update public.games
     set status = 'expired', updated_at = now()
   where id = p_game_id
     and status = 'waiting';

  v_retired := found;
  return v_retired;
end;
$$;

revoke all on function public.abandon_game(uuid) from public, anon;
grant execute on function public.abandon_game(uuid) to authenticated;

/* The rooms whose players are long gone, retired now rather than on the next
   lobby visit — including whatever a test run left behind. A `playing` row is
   swept too: six hours after the last move neither player is coming back, and
   the row is history whatever its status still says. */
update public.games
   set status = 'expired', updated_at = now()
 where (status = 'waiting' and created_at < now() - interval '6 hours')
    or (status = 'playing' and last_move_at < now() - interval '6 hours');
