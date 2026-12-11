/**
 * The only place an online chess game can change.
 *
 * Responsibility split:
 *
 *   * the browser draws the board and asks for a move;
 *   * this function decides whether the move is legal, whose turn it is, how
 *     much clock the mover actually used, and whether the game is over;
 *   * Postgres (`finish_game`) pays the rating.
 *
 * That means the `move`, `resign` and `result` broadcasts the other client
 * listens to are emitted from here with the service role, not by a player. A
 * browser can no longer send a `resign` for the opponent's colour — the seat is
 * read from `game_members`, never from the payload.
 *
 * Leaving is an action of its own (`abandon`): a room nobody ever joined is
 * retired, and a game that was under way is a forfeit. Which of the two it is
 * is read from the row here, not asserted by the browser that is walking out,
 * so closing the tab cannot be turned into a way to avoid a rated loss.
 *
 * Deploy:  supabase functions deploy game-move
 */

import { createClient } from 'npm:@supabase/supabase-js@2';
import { Chess } from 'npm:chess.js@1.4.0';

const cors = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

/**
 * How long a seat may be gone before the game is forfeited.
 *
 * A closed tab and a refreshed one are the same event to the browser, so a
 * departure is a stamp rather than a result: the seat that comes back clears it
 * with its first call. Ten seconds is long enough for a reload to boot and
 * speak, and short enough that the player who stayed is not left watching a
 * dead board.
 */
const LEFT_GRACE_MS = 10_000;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });
}

interface GameRow {
  id: string;
  code: string;
  control: string;
  status: 'waiting' | 'playing' | 'finished' | 'expired';
  fen: string;
  sans: string[];
  turn: 'w' | 'b';
  initial_ms: number;
  increment_ms: number;
  white_ms: number;
  black_ms: number;
  rated: boolean;
  result: string | null;
  reason: string | null;
  started_at: string | null;
  last_move_at: string;
  white_left_at: string | null;
  black_left_at: string | null;
}

/** The same shape `PvpSnapshot` has on the client. */
function snapshotOf(game: GameRow, overrides: Partial<GameRow> = {}) {
  const row = { ...game, ...overrides };
  return {
    sans: row.sans,
    fen: row.fen,
    whiteTimeMs: row.white_ms,
    blackTimeMs: row.black_ms,
    ply: row.sans.length,
    status: row.status === 'finished' ? 'finished' : 'playing',
    result: row.result,
    reason: row.reason,
    flaggedColor: null as 'w' | 'b' | null,
    startedAt: row.started_at ? new Date(row.started_at).getTime() : Date.now(),
  };
}

Deno.serve(async (request) => {
  /* Every refusal is logged as well as answered: the board's one line is easy
     to lose, and the log is what says whether the request arrived at all.
     `trace` fills in as the request gets further in. */
  const trace: { userId?: string; gameId?: string } = {};
  const refuse = (status: number, message: string): Response => {
    console.warn('[game-move] refused', status, message, JSON.stringify(trace));
    return json({ error: message }, status);
  };

  if (request.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (request.method !== 'POST') return refuse(405, 'Use POST.');

  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anonKey || !serviceKey) {
    return refuse(500, 'The function is missing its Supabase environment.');
  }

  const authorization = request.headers.get('Authorization') ?? '';
  if (!authorization.toLowerCase().startsWith('bearer ')) {
    return refuse(401, 'Sign in first.');
  }

  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const userClient = createClient(url, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: auth, error: authError } = await userClient.auth.getUser();
  if (authError || !auth.user) return refuse(401, 'Sign in first.');
  const userId = auth.user.id;
  trace.userId = userId;

  /* One allowance per account, shared by every action: a legal move, a resign
     and a flag report each cost a read, a write and a broadcast, and a stream
     of illegal ones still costs the parse. 120 a minute is far above a bullet
     game (the fastest legal pace is about one move a second) and far below what
     a script would send. */
  const allowance = await admin.rpc('consume_rate_limit', {
    p_user: userId,
    p_action: 'game-move',
    p_limit: 120,
    p_window_seconds: 60,
  });
  if (allowance.error) {
    console.error('[game-move] rate limiter unavailable', allowance.error.message);
    return json(
      { error: 'Rate limiting is not installed on this account yet. Run supabase/migrations/0017_rate_limits.sql.' },
      503,
    );
  }
  if (allowance.data !== true) {
    return refuse(429, 'Too many moves at once. Try again in a moment.');
  }

  let body: {
    gameId?: unknown;
    action?: unknown;
    from?: unknown;
    to?: unknown;
    promotion?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return refuse(400, 'Expected a JSON body.');
  }

  const gameId = typeof body.gameId === 'string' ? body.gameId : '';
  const action = body.action;
  trace.gameId = gameId || undefined;
  if (!/^[0-9a-f-]{36}$/i.test(gameId)) return refuse(400, 'That move did not name a game.');
  if (
    action !== 'move' &&
    action !== 'resign' &&
    action !== 'flag' &&
    action !== 'abandon' &&
    action !== 'depart' &&
    action !== 'sync'
  ) {
    return refuse(400, 'Unknown action.');
  }

  const { data: game, error: gameError } = await admin
    .from('games')
    .select('*')
    .eq('id', gameId)
    .maybeSingle<GameRow>();
  /*
   * Three different problems, three different answers — they used to share one
   * "Unknown game.", which said nothing about which had happened:
   *
   *   * no usable id in the body: the client never seated itself, or the
   *     deployed function and the client disagree about the field name;
   *   * the read failed: the row may be there and Postgres would not answer;
   *   * no row: the id the client holds is not a game in this project.
   *
   * 400, not 404: the gateway answers 404 for a function that was never
   * deployed, and the client reads 404 as exactly that.
   */
  if (gameError) {
    console.error('[game-move] game lookup failed', gameError.code, gameError.message, gameId);
    return refuse(500, 'The game could not be read.');
  }
  if (!game) return refuse(400, `That game is not on the server (${gameId}).`);

  const { data: members } = await admin
    .from('game_members')
    .select('user_id, color')
    .eq('game_id', gameId);
  const seat = (members ?? []).find((member) => member.user_id === userId);
  if (!seat) return refuse(403, 'You are not seated in this game.');

  const color = seat.color as 'w' | 'b';
  const opponentSeated = (members ?? []).some((member) => member.user_id !== userId);

  const broadcast = async (event: string, payload: unknown): Promise<boolean> => {
    try {
      const response = await fetch(`${url}/realtime/v1/api/broadcast`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
        },
        body: JSON.stringify({
          messages: [{ topic: `pvp:${game.code}`, event, payload, private: true }],
        }),
      });
      if (!response.ok) {
        console.warn('[game-move] broadcast rejected', response.status, await response.text());
        return false;
      }
      return true;
    } catch (cause) {
      console.warn('[game-move] broadcast failed', cause);
      return false;
    }
  };

  /*
   * The server stamp of the row `finish_game` just paid, read back afterwards.
   *
   * The result carries the new numbers but not when they were written, and the
   * device clock cannot say: the browser may be a minute fast or a day slow.
   * `player_ratings.updated_at` is written by the server's `now()`, so it is
   * read once here, after the result is committed, and sent with each seat's
   * move. The client orders later reads against this stamp instead of against
   * its own clock.
   *
   * Read with the caller's own signed-in client, not the service role: the
   * rating table is readable by any signed-in player (0013), while the service
   * role holds no grant on this project's tables (0019) and would be refused
   * with 42501. Nothing here writes, so the caller's token buys it no power.
   *
   * `rating_category` is the SQL that `finish_game` bucketed the game into, so
   * the row the stamp comes from is the row the result went to. A read that
   * fails costs only the stamp: the result is already recorded, it still goes
   * out, and the client keeps the stamp it already holds.
   */
  const stampRatings = async (
    outcome: unknown,
    initialMs: number,
    seats: Array<{ user_id: string; color: string }>,
  ): Promise<Record<string, unknown> | null> => {
    const paid = (outcome ?? null) as Record<string, unknown> | null;
    if (!paid) return null;
    const userIds = seats.map((member) => member.user_id);
    if (userIds.length === 0) return paid;
    /* An unrated game writes no rows: the sides come back with `after: null`,
       and there is nothing for a stamp to name. */
    const paidSide = (side: unknown) =>
      Boolean(side) && typeof (side as { after?: unknown }).after === 'number';
    if (!paidSide(paid.white) && !paidSide(paid.black)) return paid;

    const { data: category, error: categoryError } = await userClient.rpc('rating_category', {
      p_initial_ms: initialMs,
    });
    if (categoryError || typeof category !== 'string') {
      console.warn('[game-move] rating category read failed', categoryError?.message, gameId);
      return paid;
    }

    const { data, error } = await userClient
      .from('player_ratings')
      .select('user_id, updated_at')
      .eq('category', category)
      .in('user_id', userIds);
    if (error) {
      console.warn('[game-move] rating stamp read failed', error.code, error.message, gameId);
      return paid;
    }

    const stampFor = (seatColor: 'w' | 'b'): string | null => {
      const member = seats.find((candidate) => candidate.color === seatColor);
      if (!member) return null;
      const row = (data ?? []).find((candidate) => candidate.user_id === member.user_id);
      return row?.updated_at ?? null;
    };
    const withStamp = (side: unknown, seatColor: 'w' | 'b') =>
      side && typeof side === 'object'
        ? { ...(side as Record<string, unknown>), updated_at: stampFor(seatColor) }
        : side;

    return { ...paid, white: withStamp(paid.white, 'w'), black: withStamp(paid.black, 'b') };
  };

  /* `row` is the game as the caller has it. A move that ended the game passes
     the row it just wrote: the result broadcast carries a snapshot, and a
     mate's snapshot is the position *after* the mating move. */
  const endGame = async (
    result: string,
    reason: string,
    flaggedColor: 'w' | 'b' | null,
    row: GameRow = game,
  ) => {
    const { data: outcome, error } = await admin.rpc('finish_game', {
      p_game_id: gameId,
      p_result: result,
      p_reason: reason,
    });
    if (error) {
      console.error('[game-move] finish_game failed', error.message);
      return json({ error: 'The result could not be recorded.' }, 502);
    }

    /* `finish_game` is idempotent: a retried or racing request finds the game
       finished and hands back the result that was actually recorded. That
       recorded result is the one to broadcast — two seats leaving at once must
       not each announce themselves as the winner. */
    const settled = (outcome ?? {}) as { result?: string; reason?: string };
    const finalResult = typeof settled.result === 'string' ? settled.result : result;
    const finalReason = typeof settled.reason === 'string' ? settled.reason : reason;
    const finished = { ...row, status: 'finished' as const, result: finalResult, reason: finalReason };
    const snapshot = { ...snapshotOf(finished), flaggedColor };
    /* Read after the write, so the stamp names this result and not an older one. */
    const ratings = await stampRatings(outcome, row.initial_ms, members ?? []);
    const paid = ratings ?? {};
    await broadcast('result', { ...paid, snapshot });
    return json({
      ok: true,
      result: finalResult,
      reason: finalReason,
      snapshot,
      ratings,
    });
  };

  /* A room that never got going is retired, not settled: nothing was at stake,
     so there is no result to record and no rating to move. */
  const retireRoom = async (): Promise<Response> => {
    const { error } = await admin
      .from('games')
      .update({ status: 'expired', updated_at: new Date().toISOString() })
      .eq('id', gameId)
      .in('status', ['waiting', 'playing']);
    if (error) {
      console.error('[game-move] expire failed', error.message, gameId);
      return json({ error: 'The room could not be retired.' }, 502);
    }
    return json({ ok: true, expired: true, result: null, reason: 'abandonment' });
  };

  /* This seat's own stamp, and the other seat's, as the row was read above. */
  const leftColumn = color === 'w' ? 'white_left_at' : 'black_left_at';

  /* ------------------------------------------------------------- abandon -- */
  /*
   * A player walking out of the room, because they said so.
   *
   * Two different things, and the row decides which — never the client:
   *
   *   * a room that never got going is retired. Nobody has moved, so there is
   *     nothing to forfeit; chess servers abort such a game rather than rate
   *     it, and this keeps `waiting` rooms out of every list of live games;
   *   * a game with moves on the board is a forfeit. The loser is the seat
   *     `game_members` gives this account, so leaving costs the same as
   *     resigning and walking out is not a quiet way to dodge a rated loss.
   */
  if (action === 'abandon') {
    if (game.status === 'finished' || game.status === 'expired') {
      return json({ ok: true, alreadyOver: true, status: game.status });
    }
    if (!opponentSeated || game.sans.length === 0) return retireRoom();
    return endGame(color === 'w' ? '0-1' : '1-0', 'abandonment', null);
  }

  /* -------------------------------------------------------------- depart -- */
  /*
   * A tab that is going away, when nobody can yet tell whether it will be back.
   *
   * A refresh fires this exactly as a close does, so settling here would take
   * the game off a player who is about to reload straight back into it. The
   * seat is stamped gone instead; the game keeps running.
   *
   * A room with no second seat, or one still `waiting` for it, has nothing to
   * come back to and is retired here — a host who closes the tab on a code
   * should not leave it listed as a live game for six hours. The move count is
   * deliberately not part of that test: a board that has not been played on yet
   * is still a board somebody pressed Start on, and a reload in its first
   * seconds must not cost the game.
   */
  if (action === 'depart') {
    if (game.status === 'finished' || game.status === 'expired') {
      return json({ ok: true, alreadyOver: true, status: game.status });
    }
    if (!opponentSeated || game.status === 'waiting') return retireRoom();

    const stamp = new Date().toISOString();
    const { error } = await admin
      .from('games')
      .update(color === 'w' ? { white_left_at: stamp } : { black_left_at: stamp })
      .eq('id', gameId)
      .eq('status', 'playing');
    if (error) {
      console.error('[game-move] depart failed', error.message, gameId);
      return json({ error: 'The departure could not be recorded.' }, 502);
    }
    return json({ ok: true, departed: true, graceMs: LEFT_GRACE_MS });
  }

  if (!opponentSeated && game.status !== 'playing') {
    return refuse(409, 'Your opponent has not joined yet.');
  }

  /*
   * Anything else a seat says about the game means that seat is here: the
   * reload that came back, a move, the board's poll. Clearing the stamp is what
   * turns a refresh back into a reconnection, and it has to happen before the
   * other seat is reckoned with below.
   */
  if (game[leftColumn]) {
    const { error } = await admin
      .from('games')
      .update(color === 'w' ? { white_left_at: null } : { black_left_at: null })
      .eq('id', gameId);
    if (error) console.warn('[game-move] left stamp not cleared', error.message, gameId);
  }

  /* --------------------------------------------------------------- sync -- */
  /*
   * This seat's word with the server while the game runs, every few seconds.
   *
   * It is two things at once: "still here" (the stamp above was just cleared),
   * and the reckoning for the other seat. Once that seat has been stamped gone
   * for longer than the grace it is not coming back, and the game is theirs to
   * lose — `finish_game` records it and pays the rating.
   */
  if (action === 'sync') {
    /* The row's status goes back with it: a board that is still open has to be
       told when the room under it was retired, not left to find out from a
       refused move. */
    if (game.status !== 'playing') return json({ ok: true, alreadyOver: true, status: game.status });

    const otherLeftAt = color === 'w' ? game.black_left_at : game.white_left_at;
    if (otherLeftAt && Date.now() - new Date(otherLeftAt).getTime() >= LEFT_GRACE_MS) {
      return endGame(color === 'w' ? '1-0' : '0-1', 'abandonment', null);
    }

    return json({ ok: true, snapshot: snapshotOf(game) });
  }

  /* --------------------------------------------------------------- resign -- */
  if (action === 'resign') {
    if (game.status === 'finished') return json({ ok: true, alreadyFinished: true });
    const result = color === 'w' ? '0-1' : '1-0';
    await broadcast('resign', { color });
    return endGame(result, 'resignation', null);
  }

  if (game.status !== 'playing') {
    return refuse(409, 'The game is not running.');
  }
  if (game.turn !== color) return refuse(409, 'It is not your turn.');

  const untimed = game.initial_ms === 0;
  const elapsed = Math.max(0, Date.now() - new Date(game.last_move_at).getTime());
  const mineBefore = color === 'w' ? game.white_ms : game.black_ms;
  /* The first move starts the game, so the time spent waiting for the opponent
     to press Start is not charged to White. After that, every move is measured
     from the previous one. */
  const firstMove = game.sans.length === 0;
  const remaining = untimed ? 0 : Math.max(0, mineBefore - (firstMove ? 0 : elapsed));

  /* ----------------------------------------------------------- the clock -- */
  if (!untimed && remaining <= 0) {
    const result = color === 'w' ? '0-1' : '1-0';
    return endGame(result, 'timeout', color);
  }

  /* Either seat may report a fallen flag, but the server checks the clock: the
     flagged colour must be the side to move, and its remaining time must
     actually be gone. A winner cannot claim a timeout that did not happen. */
  if (action === 'flag') {
    const reported = (body as { color?: unknown }).color;
    const flagged: 'w' | 'b' =
      reported === 'w' || reported === 'b' ? reported : game.turn === 'w' ? 'b' : 'w';

    if (flagged !== game.turn) return refuse(409, 'That clock is not running.');
    const flaggedMs = flagged === 'w' ? game.white_ms : game.black_ms;
    if (untimed || flaggedMs - (game.sans.length === 0 ? 0 : elapsed) > 0) {
      return refuse(409, 'That clock still has time.');
    }
    return endGame(flagged === 'w' ? '0-1' : '1-0', 'timeout', flagged);
  }

  /* ---------------------------------------------------------------- move -- */
  const from = typeof body.from === 'string' ? body.from : '';
  const to = typeof body.to === 'string' ? body.to : '';
  const promotion = typeof body.promotion === 'string' ? body.promotion : undefined;
  if (!/^[a-h][1-8]$/.test(from) || !/^[a-h][1-8]$/.test(to)) {
    return refuse(400, 'That is not a square.');
  }
  if (promotion && !/^[qrbn]$/.test(promotion)) {
    return refuse(400, 'Unknown promotion piece.');
  }

  const chess = new Chess(game.fen);
  let played;
  try {
    played = chess.move({ from, to, promotion });
  } catch {
    played = null;
  }
  if (!played) return refuse(422, 'That move is not legal.');

  const sans = [...game.sans, played.san];
  /* An increment can take a clock above its starting time (5+3 does exactly
     that), so the new reading is not clamped to `initial_ms`. */
  const nextWhite = color === 'w' ? remaining + game.increment_ms : game.white_ms;
  const nextBlack = color === 'b' ? remaining + game.increment_ms : game.black_ms;

  /* Compare-and-set: two moves racing for the same ply cannot both land. */
  const { data: updated, error: updateError } = await admin
    .from('games')
    .update({
      fen: chess.fen(),
      sans,
      turn: chess.turn(),
      white_ms: nextWhite,
      black_ms: nextBlack,
      last_move_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', gameId)
    .eq('status', 'playing')
    .eq('turn', color)
    .select('*')
    .maybeSingle<GameRow>();

  if (updateError || !updated) {
    return refuse(409, 'That move was already played.');
  }

  await broadcast('move', {
    move: { from: played.from, to: played.to, promotion: played.promotion },
    fen: updated.fen,
    whiteTimeMs: updated.white_ms,
    blackTimeMs: updated.black_ms,
    serverTimestamp: Date.now(),
    ply: sans.length,
    color,
  });

  if (chess.isGameOver()) {
    const result = chess.isCheckmate()
      ? chess.turn() === 'w'
        ? '0-1'
        : '1-0'
      : '1/2-1/2';
    const reason = chess.isCheckmate()
      ? 'checkmate'
      : chess.isStalemate()
        ? 'stalemate'
        : chess.isInsufficientMaterial()
          ? 'insufficient-material'
          : chess.isThreefoldRepetition()
            ? 'threefold-repetition'
            : 'fifty-move';
    return endGame(result, reason, null, updated);
  }

  return json({
    ok: true,
    snapshot: snapshotOf(updated),
    ply: sans.length,
  });
});
