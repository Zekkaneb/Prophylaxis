-- The guest seat belongs to a second account, never to the host's own.
--
-- `join_game` used to answer any existing member with the room id and nothing
-- else. That made the worst lobby failure silent: a host who pasted their own
-- code into a second window was handed the White seat it already held, the room
-- stayed at one member, and every move was then refused by `game-move` with
-- "Your opponent has not joined yet." One person, both sides of a board that
-- could never move — and nothing on screen said why.
--
-- The seat is still returned to a member who is *rejoining* a room that has
-- both players in it; that is what the lobby's resume card relies on. What is
-- refused is the case with no second player in it at all: an account that holds
-- the only seat in the room asking to join as the guest. The refusal is raised
-- here, before a channel is opened, so the message names the problem instead of
-- the first move discovering it.
--
-- `create_game` is untouched: a host reopening its own room is a member asking
-- for the seat it already has, which is the correct answer there.
--
-- Safe to run more than once.

create or replace function public.join_game(p_code text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code text;
  v_game public.games;
  v_seats integer;
  v_mine text;
begin
  if auth.uid() is null then
    raise exception 'join_game requires an authenticated user'
      using errcode = '28000';
  end if;

  v_code := upper(btrim(coalesce(p_code, '')));
  if v_code !~ '^[A-Z0-9]{4,8}$' then
    raise exception 'a room code is 4 to 8 letters or digits'
      using errcode = '22023';
  end if;

  select *
    into v_game
    from public.games
   where code = v_code
     and status in ('waiting', 'playing')
     for update;

  if not found then
    raise exception 'No room is open with that code.'
      using errcode = 'P0002';
  end if;

  select count(*) into v_seats from public.game_members where game_id = v_game.id;

  select color
    into v_mine
    from public.game_members
   where game_id = v_game.id
     and user_id = auth.uid();

  if found then
    /* A room with both players seated: this is a rejoin, so the seat stands. */
    if v_seats >= 2 then
      return v_game.id;
    end if;

    /* The only seat in the room is the one this account is already holding.
       Returning the room id here is what let one account sit on both sides:
       there is no second player, so `game-move` refuses every move. */
    raise exception
      'You are already in this room as %, and no second account has taken the other seat. Sign in as a different player in the other window, or share the code with a friend.',
      case v_mine when 'w' then 'White' else 'Black' end
      using errcode = '23505';
  end if;

  if v_seats >= 2 then
    raise exception 'That room is already full.'
      using errcode = '23505';
  end if;

  insert into public.game_members (game_id, user_id, color)
  values (v_game.id, auth.uid(), 'b');

  update public.games
     set status = 'playing',
         started_at = coalesce(started_at, now()),
         last_move_at = now(),
         updated_at = now()
   where id = v_game.id;

  return v_game.id;
end;
$$;

revoke all on function public.join_game(text) from public, anon;
grant execute on function public.join_game(text) to authenticated;
