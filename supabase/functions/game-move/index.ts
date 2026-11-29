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
  if (action !== 'move' && action !== 'resign' && action !== 'flag') {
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

  const endGame = async (result: string, reason: string, flaggedColor: 'w' | 'b' | null) => {
    const { data: outcome, error } = await admin.rpc('finish_game', {
      p_game_id: gameId,
      p_result: result,
      p_reason: reason,
    });
    if (error) {
      console.error('[game-move] finish_game failed', error.message);
      return json({ error: 'The result could not be recorded.' }, 502);
    }

    const finished = { ...game, status: 'finished' as const, result, reason };
    const snapshot = { ...snapshotOf(finished), flaggedColor };
    await broadcast('result', { ...outcome, snapshot });
    return json({ ok: true, result, reason, snapshot, ratings: outcome ?? null });
  };

  if (!opponentSeated && game.status !== 'playing') {
    return refuse(409, 'Your opponent has not joined yet.');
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
    return endGame(result, reason, null);
  }

  return json({
    ok: true,
    snapshot: snapshotOf(updated),
    ply: sans.length,
  });
});
