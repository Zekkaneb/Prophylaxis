import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase, syncConfigured } from '../sync/client.ts';
import type { PlayColor, ResultReason } from './types.ts';
import type { PvpTimeControl } from './pvp.ts';

/**
 * Online PvP over a private Supabase Realtime channel.
 *
 * The room is a row now (`games` + `game_members`), not just a channel name:
 * the channel `pvp:<code>` is private, and the policy on `realtime.messages`
 * lets only the two seated accounts read or write it (migration 0014).
 *
 * Moves are not sent by the players. `sendMove` posts to the `game-move` Edge
 * Function, which validates the move with chess.js, deducts the clock from the
 * server's `last_move_at`, writes the position and *then* broadcasts it to the
 * room. `onMove` therefore only ever receives moves the server accepted, and a
 * `resign` packet always comes from the function, never from the opponent's
 * browser.
 *
 * Presence carries who is in the room and the name each seat is shown under.
 * Nothing in it is authoritative: ratings come from the server's own record.
 */

export interface PvpIdentity {
  name: string;
  elo: number;
  /** The player's own picture, so the other side sees a face, not initials. */
  avatar?: string;
  /** The flag they play under, so the other seat is not just a name. */
  country?: string | null;
}

/**
 * A whole game in one message.
 *
 * Broadcast cannot replay history, so a client that joins (or rejoins) mid-game
 * asks for this and rebuilds from it: the moves, the position, both clocks as
 * the other side sees them and whether the game is already over.
 */
export interface PvpSnapshot {
  sans: string[];
  fen: string;
  whiteTimeMs: number;
  blackTimeMs: number;
  ply: number;
  status: 'playing' | 'finished';
  result: '1-0' | '0-1' | '1/2-1/2' | null;
  /** A `ResultReason`; typed loosely so an older peer cannot break the room. */
  reason: ResultReason | null;
  flaggedColor: 'w' | 'b' | null;
  startedAt: number;
}

export interface PvpMovePayload {
  /** `from`+`to`+promotion, the same UCI the local board produces. */
  move: { from: string; to: string; promotion?: string };
  fen: string;
  whiteTimeMs: number;
  blackTimeMs: number;
  /** The mover's clock reading at the moment of sending. */
  serverTimestamp: number;
  ply: number;
  /** Who moved, so a stale or echoed message can be ignored. */
  color: PlayColor;
}

/** One seat's rating move, as the server paid it. */
export interface PvpRatingMove {
  before: number | null;
  after: number | null;
  delta: number | null;
}

/** The authoritative end of a game, broadcast by the game-move function. */
export interface PvpServerResult {
  result: '1-0' | '0-1' | '1/2-1/2' | null;
  reason: ResultReason | null;
  snapshot: PvpSnapshot;
  ratings?: {
    white?: PvpRatingMove | null;
    black?: PvpRatingMove | null;
  } | null;
}

export type RoomStatus = 'idle' | 'connecting' | 'waiting' | 'ready' | 'error' | 'closed';

export interface PvpRoomState {
  code: string | null;
  role: 'host' | 'guest' | null;
  status: RoomStatus;
  error: string | null;
  /** The other seat is present. */
  opponentHere: boolean;
  /** The other seat's name and rating, once it has announced them. */
  opponent: PvpIdentity | null;
  /** The `games` row this room is playing. Null until the seat is created. */
  gameId: string | null;
  /** The colour the server seated this account as. Null until it is known. */
  color: PlayColor | null;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function newRoomCode(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');
}

const GAME_SERVER_MISSING =
  'The game server is not deployed on this account yet. Run supabase/migrations (0013 onward), then deploy the game-move function.';

const SOLO_ROOM =
  'This room has only your account in it. An online game needs two different accounts — sign in as a second player in the other window, or send the code to a friend.';

/** Which of two very different problems a refused room call is. */
function readableRoomError(message: string): string {
  /* Postgres refuses the call before the function body runs when the caller is
     not signed in: `authenticated` holds EXECUTE and `anon` does not, so a
     visitor gets "permission denied for function create_game" rather than the
     function's own "requires an authenticated user". Both mean one thing. */
  if (/permission denied for function|requires an authenticated user/i.test(message)) {
    return 'Online rooms need an account. Sign in from the account menu, then try again.';
  }
  /* PostgREST answers this until the migration ran. */
  if (/could not find the function|schema cache/i.test(message)) {
    return GAME_SERVER_MISSING;
  }
  return message;
}

/**
 * What an `invoke` failure actually was.
 *
 * A deployed function answers a refusal with an `error` of its own; the gateway
 * answers 404 `NOT_FOUND` when no deployment matches the name. Only the body
 * tells them apart — the status cannot — and telling them apart is the whole
 * point: a refusal read as "the function was never deployed" sends the player
 * off to run migrations that are already there.
 */
async function readInvokeError(
  error: unknown,
): Promise<{ missing: boolean; reason: string | null }> {
  const context = (error as { context?: { status?: number; json?: () => Promise<unknown> } } | null)
    ?.context;
  let body: { error?: unknown } | null = null;
  if (typeof context?.json === 'function') {
    try {
      body = (await context.json()) as { error?: unknown };
    } catch {
      body = null;
    }
  }

  const reason = typeof body?.error === 'string' ? body.error : null;
  if (reason) return { missing: false, reason };

  const message = (error as { message?: unknown } | null)?.message;
  return {
    missing: context?.status === 404 || (typeof message === 'string' && /not found/i.test(message)),
    reason: null,
  };
}

interface RoomSeat {
  user_id: string;
  color: PlayColor;
}

/**
 * The room's seats, read from Postgres.
 *
 * The policy on `game_members` shows a room to the accounts seated in it, so a
 * seated client can see both rows — which is the only way to tell a guest that
 * the second seat never appeared.
 */
async function readSeats(gameId: string): Promise<RoomSeat[] | null> {
  if (!supabase) return null;
  const { data, error } = await supabase
    .from('game_members')
    .select('user_id, color')
    .eq('game_id', gameId);
  if (error || !data) return null;
  return data as RoomSeat[];
}

/**
 * The game as Postgres has it.
 *
 * The policy on `games` shows a seated player its own row, so a client can read
 * the authority directly instead of asking the other seat for a snapshot. That
 * matters after a refusal: the position has to come back off even when the
 * opponent's tab is already closed.
 */
async function readGameRow(gameId: string): Promise<PvpSnapshot | null> {
  if (!supabase) return null;
  const { data, error } = await supabase
    .from('games')
    .select('fen, sans, white_ms, black_ms, status, result, reason, started_at')
    .eq('id', gameId)
    .maybeSingle();
  if (error || !data) return null;

  const row = data as {
    fen: string;
    sans: string[] | null;
    white_ms: number;
    black_ms: number;
    status: string;
    result: PvpSnapshot['result'];
    reason: PvpSnapshot['reason'];
    started_at: string | null;
  };
  const sans = row.sans ?? [];
  return {
    sans,
    fen: row.fen,
    whiteTimeMs: row.white_ms,
    blackTimeMs: row.black_ms,
    ply: sans.length,
    status: row.status === 'finished' ? 'finished' : 'playing',
    result: row.result,
    reason: row.reason,
    flaggedColor: null,
    startedAt: row.started_at ? new Date(row.started_at).getTime() : Date.now(),
  };
}

/**
 * Which colour the server actually seated this account in.
 *
 * The lobby's role ("the host plays White") is a convention; the row is the
 * truth. They come apart in one real case: joining a code this account already
 * hosts, where `join_game` hands back the seat it already had instead of taking
 * the empty one. That is also the only way one person ends up on both sides of
 * their own board — and the game-move function will not run a game with one
 * seat — so a guest that finds no second row is told here, instead of on a
 * board where no move can ever be accepted.
 */
async function seatDetails(
  gameId: string,
  role: 'host' | 'guest',
): Promise<{ color: PlayColor | null; error: string | null }> {
  const client = supabase;
  if (!client) return { color: null, error: null };
  const seats = await readSeats(gameId);
  if (!seats) return { color: null, error: null };

  const { data } = await client.auth.getSession();
  const me = data.session?.user.id ?? null;
  const color = seats.find((seat) => seat.user_id === me)?.color ?? null;
  if (role === 'guest' && seats.length < 2) return { color, error: SOLO_ROOM };
  return { color, error: null };
}

/** What `finish_game`/`create_game` store as the control id. */
function controlId(control: PvpTimeControl): string {
  return control.untimed ? 'unlimited' : `${control.initialSeconds / 60}+${control.bonusSeconds}`;
}

/**
 * Is `game-move` reachable?
 *
 * `create_game` and `join_game` live in Postgres, so a room can be seated on a
 * project where the Edge Function was never deployed — and then no move can
 * ever be played, because the function is what writes and broadcasts it. One
 * cheap call with an empty body answers that before a board is opened: a
 * deployed function refuses the body (400), a missing one is a 404.
 *
 * A network failure answers true: that is an outage, and the room's own
 * connection state reports it rather than this probe guessing.
 */
async function probeGameServer(): Promise<boolean> {
  if (!syncConfigured || !supabase) return false;
  try {
    const { error } = await supabase.functions.invoke('game-move', { body: {} });
    if (!error) return true;
    return !(await readInvokeError(error)).missing;
  } catch {
    return true;
  }
}

export interface OnlineRoomApi extends PvpRoomState {
  /** `code` opens a room matchmaking already put this player in. */
  create: (control: PvpTimeControl, identity: PvpIdentity, code?: string) => void;
  join: (code: string, control: PvpTimeControl, identity: PvpIdentity) => void;
  leave: () => void;
  /**
   * Asks the server to play this move, and resolves with the game as the server
   * wrote it — or null when the move was refused or never arrived. The board
   * takes its clocks from that snapshot instead of waiting for the move to
   * come back over the channel.
   */
  sendMove: (payload: PvpMovePayload) => Promise<PvpSnapshot | null>;
  onMove: (handler: (payload: PvpMovePayload) => void) => () => void;
  /**
   * A move the server refused. The board takes its optimistic move back off and
   * says why: keeping a move the game does not have leaves the two boards on two
   * different positions, and neither can move again.
   */
  onReject: (handler: (reason: string | null) => void) => () => void;
  /** Only ever called for this screen's own side; the server decides the result. */
  sendResign: (color: PlayColor) => void;
  onResign: (handler: (color: PlayColor) => void) => () => void;
  /**
   * Reports a fallen flag. The server verifies the flagged clock itself — this
   * is a notification, not a result.
   */
  sendFlag: (color: PlayColor) => void;
  /** "Start" carries the time control, so both clients begin on the same one. */
  sendStart: (control: PvpTimeControl) => void;
  onStart: (handler: (control: PvpTimeControl) => void) => () => void;
  /** Asks the other seat for the game as it stands, after a rejoin. */
  requestSnapshot: () => void;
  sendSnapshot: (snapshot: PvpSnapshot) => void;
  onSnapshot: (handler: (snapshot: PvpSnapshot) => void) => () => void;
  /** The verified end of the game, with the rating the server paid each side. */
  onResult: (handler: (result: PvpServerResult) => void) => () => void;
  /**
   * The game as it stands, for answering a rejoin. The board registers this so
   * the channel can reply without holding any game state itself.
   */
  provideSnapshot: (provider: (() => PvpSnapshot | null) | null) => void;
  /** Opens an existing room under a kept role, instead of creating or joining. */
  rejoin: (
    code: string,
    role: 'host' | 'guest',
    control: PvpTimeControl,
    identity: PvpIdentity,
  ) => void;
}

type RoomChannel = ReturnType<NonNullable<typeof supabase>['channel']>;
type BroadcastMessage = Parameters<RoomChannel['send']>[0];

/**
 * Broadcasts are fire-and-forget, but Supabase rejects when the socket is
 * already gone (backgrounded phone, dropped Wi-Fi). Swallowing that keeps an
 * offline moment out of the console as an unhandled rejection; the room's own
 * connection state is what reports the outage to the players.
 */
function send(channel: RoomChannel, message: BroadcastMessage): void {
  void channel.send(message).catch(() => {});
}

/**
 * Creates or joins the `games` row this room plays in.
 *
 * This has to happen before subscribing: the policy on `realtime.messages`
 * asks `game_members`, so a client with no seat would be refused.
 */
async function seatRoom(
  code: string,
  role: 'host' | 'guest',
  control: PvpTimeControl,
): Promise<{ gameId: string | null; color: PlayColor | null; error: string | null }> {
  if (!syncConfigured || !supabase) {
    return { gameId: null, color: null, error: GAME_SERVER_MISSING };
  }

  const initialMs = control.untimed ? 0 : Math.max(0, Math.round(control.initialSeconds * 1000));
  const incrementMs = control.untimed ? 0 : Math.max(0, Math.round(control.bonusSeconds * 1000));

  try {
    const { data, error } =
      role === 'host'
        ? await supabase.rpc('create_game', {
            p_code: code,
            p_control: controlId(control),
            p_initial_ms: initialMs,
            p_increment_ms: incrementMs,
            p_rated: !control.untimed,
          })
        : await supabase.rpc('join_game', { p_code: code });

    if (error) return { gameId: null, color: null, error: readableRoomError(error.message) };
    const gameId = typeof data === 'string' ? data : null;
    if (!gameId) return { gameId: null, color: null, error: null };
    const seat = await seatDetails(gameId, role);
    return { gameId, color: seat.color, error: seat.error };
  } catch (cause) {
    return {
      gameId: null,
      color: null,
      error: cause instanceof Error ? readableRoomError(cause.message) : GAME_SERVER_MISSING,
    };
  }
}

export function useOnlineRoom(): OnlineRoomApi {
  const [state, setState] = useState<PvpRoomState>({
    code: null,
    role: null,
    status: 'idle',
    error: null,
    opponentHere: false,
    opponent: null,
    gameId: null,
    color: null,
  });

  const channelRef = useRef<RoomChannel | null>(null);
  const gameIdRef = useRef<string | null>(null);
  /* Incremented on every open/leave: an in-flight seat request must not open a
     channel for a room the player already left. */
  const openToken = useRef(0);
  const moveHandlers = useRef(new Set<(payload: PvpMovePayload) => void>());
  const resignHandlers = useRef(new Set<(color: PlayColor) => void>());
  const startHandlers = useRef(new Set<(control: PvpTimeControl) => void>());
  const snapshotHandlers = useRef(new Set<(snapshot: PvpSnapshot) => void>());
  const resultHandlers = useRef(new Set<(result: PvpServerResult) => void>());
  const rejectHandlers = useRef(new Set<(reason: string | null) => void>());
  const snapshotProvider = useRef<(() => PvpSnapshot | null) | null>(null);

  const leave = useCallback(() => {
    openToken.current += 1;
    const channel = channelRef.current;
    channelRef.current = null;
    gameIdRef.current = null;
    if (channel) void supabase?.removeChannel(channel).catch(() => {});
    setState({
      code: null,
      role: null,
      status: 'idle',
      error: null,
      opponentHere: false,
      opponent: null,
      gameId: null,
      color: null,
    });
  }, []);

  useEffect(() => () => leave(), [leave]);

  const open = useCallback(
    (code: string, role: 'host' | 'guest', control: PvpTimeControl, identity: PvpIdentity) => {
      if (!syncConfigured || !supabase) {
        setState({
          code,
          role,
          status: 'error',
          error: 'Online play needs the app’s hosted backend, which this build does not have.',
          opponentHere: false,
          opponent: null,
          gameId: null,
          color: null,
        });
        return;
      }

      const client = supabase;

      /* Creating a room while another one is open replaces the channel; the
         old one has to be removed or it keeps receiving (and tracking
         presence) in the background. */
      const previous = channelRef.current;
      if (previous) void client.removeChannel(previous).catch(() => {});
      channelRef.current = null;
      gameIdRef.current = null;
      const token = ++openToken.current;

      setState({
        code,
        role,
        status: 'connecting',
        error: null,
        opponentHere: false,
        opponent: null,
        gameId: null,
        color: null,
      });

      void (async () => {
        /* Seating succeeds without the function, so a room that can never
           progress would otherwise look healthy until the first move fails. */
        if (!(await probeGameServer())) {
          if (token !== openToken.current) return;
          setState((current) => ({ ...current, status: 'error', error: GAME_SERVER_MISSING }));
          return;
        }

        const seat = await seatRoom(code, role, control);
        if (token !== openToken.current) return;
        if (!seat.gameId || seat.error) {
          setState((current) => ({
            ...current,
            status: 'error',
            error: seat.error ?? GAME_SERVER_MISSING,
          }));
          return;
        }
        gameIdRef.current = seat.gameId;
        /* The seat row decides the side, not the lobby's role: a move is only
           accepted for the colour the server seated this account in. */
        setState((current) => ({ ...current, gameId: seat.gameId, color: seat.color }));

        /* A private channel authorizes the socket with the account's JWT. */
        try {
          const { data } = await client.auth.getSession();
          if (data.session?.access_token) {
            await client.realtime.setAuth(data.session.access_token);
          }
        } catch {
          /* The subscribe below reports the failure. */
        }
        if (token !== openToken.current) return;

        const channel = client.channel(`pvp:${code}`, {
          config: {
            private: true,
            broadcast: { self: false },
            presence: { key: role },
          },
        });
        channelRef.current = channel;

        channel.on('broadcast', { event: 'move' }, (message) => {
          const payload = (message as { payload?: PvpMovePayload }).payload;
          if (!payload) return;
          for (const handler of moveHandlers.current) handler(payload);
        });

        channel.on('broadcast', { event: 'resign' }, (message) => {
          const color = (message as { payload?: { color?: PlayColor } }).payload?.color;
          if (color !== 'w' && color !== 'b') return;
          for (const handler of resignHandlers.current) handler(color);
        });

        channel.on('broadcast', { event: 'start' }, (message) => {
          const control = (message as { payload?: { control?: PvpTimeControl } }).payload?.control;
          if (!control) return;
          for (const handler of startHandlers.current) handler(control);
        });

        channel.on('broadcast', { event: 'state' }, (message) => {
          const snapshot = (message as { payload?: PvpSnapshot }).payload;
          if (!snapshot || !Array.isArray(snapshot.sans)) return;
          for (const handler of snapshotHandlers.current) handler(snapshot);
        });

        /* The authoritative end of the game, only ever sent by game-move. */
        channel.on('broadcast', { event: 'result' }, (message) => {
          const result = (message as { payload?: PvpServerResult }).payload;
          if (!result || !result.snapshot) return;
          for (const handler of resultHandlers.current) handler(result);
        });

        /* The seat that has been in the room all along answers with the game. */
        channel.on('broadcast', { event: 'state-request' }, () => {
          const ask = snapshotProvider.current;
          if (!ask) return;
          const snapshot = ask();
          if (!snapshot) return;
          send(channel, { type: 'broadcast', event: 'state', payload: snapshot });
        });

        channel.on('presence', { event: 'sync' }, () => {
          const states = channel.presenceState() as Record<
            string,
            Array<{ identity?: PvpIdentity }>
          >;
          const others = Object.entries(states)
            .filter(([key]) => key !== role)
            .flatMap(([, entries]) => entries);
          const opponent = others.find((entry) => entry.identity)?.identity ?? null;
          setState((current) => ({
            ...current,
            opponentHere: others.length > 0,
            opponent,
            status: others.length > 0 ? 'ready' : 'waiting',
            gameId: seat.gameId,
          }));
        });

        channel.subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            void channel.track({ role, control, identity }).catch(() => {});
            setState((current) => ({
              ...current,
              gameId: seat.gameId,
              status: current.opponentHere ? 'ready' : 'waiting',
            }));
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            setState((current) => ({
              ...current,
              status: 'error',
              error: 'The room could not be reached. Check the connection and try again.',
            }));
          }
        });
      })();
    },
    [],
  );

  const create = useCallback(
    (control: PvpTimeControl, identity: PvpIdentity, code?: string) =>
      open(code ? code.trim().toUpperCase() : newRoomCode(), 'host', control, identity),
    [open],
  );

  const requestSnapshot = useCallback(() => {
    const channel = channelRef.current;
    if (!channel) return;
    send(channel, { type: 'broadcast', event: 'state-request', payload: {} });
  }, []);

  const sendSnapshot = useCallback((snapshot: PvpSnapshot) => {
    const channel = channelRef.current;
    if (!channel) return;
    send(channel, { type: 'broadcast', event: 'state', payload: snapshot });
  }, []);

  const onSnapshot = useCallback((handler: (snapshot: PvpSnapshot) => void) => {
    snapshotHandlers.current.add(handler);
    return () => {
      snapshotHandlers.current.delete(handler);
    };
  }, []);

  const onResult = useCallback((handler: (result: PvpServerResult) => void) => {
    resultHandlers.current.add(handler);
    return () => {
      resultHandlers.current.delete(handler);
    };
  }, []);

  const join = useCallback(
    (code: string, control: PvpTimeControl, identity: PvpIdentity) => {
      const clean = code.trim().toUpperCase();
      if (clean.length < 4) {
        setState((current) => ({
          ...current,
          status: 'error',
          error: 'Enter the room code your opponent shared.',
        }));
        return;
      }
      open(clean, 'guest', control, identity);
    },
    [open],
  );

  /** Puts a failed request on the board, where the player can act on it. */
  const report = useCallback((message: string) => {
    setState((current) => (current.error === message ? current : { ...current, error: message }));
  }, []);

  /**
   * Asks the server to play this move.
   *
   * The board has already drawn it (that is what makes the piece land under
   * your finger), so a rejection is recovered by asking for the authoritative
   * game rather than by silently leaving two different positions on screen.
   * A request that never arrives is reported the same way: the board cannot
   * tell the difference between "the server said no" and "the server never
   * heard it", and a move that silently goes nowhere is the worse of the two.
   */
  const sendMove = useCallback(
    (payload: PvpMovePayload): Promise<PvpSnapshot | null> => {
      const gameId = gameIdRef.current;
      if (!syncConfigured || !supabase || !gameId) return Promise.resolve(null);

      /* The board drew the move before asking, so a move the game does not have
         comes back off rather than sitting there unconfirmed. */
      const rejected = (message: string, reason: string | null) => {
        report(message);
        for (const handler of rejectHandlers.current) handler(reason);
        /* Recover from Postgres first: the opponent's tab may be closed. Asking
           the room over the channel is only the fallback. */
        void readGameRow(gameId).then((snapshot) => {
          if (snapshot) {
            for (const handler of snapshotHandlers.current) handler(snapshot);
            return;
          }
          const channel = channelRef.current;
          if (channel) send(channel, { type: 'broadcast', event: 'state-request', payload: {} });
        });
      };

      return supabase.functions
        .invoke('game-move', {
          body: {
            gameId,
            action: 'move',
            from: payload.move.from,
            to: payload.move.to,
            promotion: payload.move.promotion,
          },
        })
        .then(async ({ data, error }) => {
          if (!error) {
            /* Accepted: whatever the last failure said is no longer true. */
            setState((current) => (current.error ? { ...current, error: null } : current));
            /* The game as the server wrote it — the position and both clocks at
               the moment it accepted the move. This reply is the reading the
               board takes; the broadcast is for the other seat. */
            return (data as { snapshot?: PvpSnapshot } | null)?.snapshot ?? null;
          }
          const { missing, reason } = await readInvokeError(error);
          /* A missing deployment is not a rejected move; saying so is the only
             thing that helps, since no move will ever be accepted. */
          if (missing) {
            rejected(GAME_SERVER_MISSING, null);
            return null;
          }
          /* The function answers with its reason ("It is not your turn.").
             Passing it through is what turns a dead board into something the
             player can act on. */
          rejected(reason ?? 'The server did not accept that move. Reloading the position…', reason);
          return null;
        })
        /* The request never reached the function: offline, DNS, a proxy, CORS.
           Nothing the server owns changed, so the board takes the move back and
           says so. */
        .catch(() => {
          rejected(
            'The move never reached the game server. Check the connection and try again.',
            null,
          );
          return null;
        });
    },
    [report],
  );

  const onMove = useCallback((handler: (payload: PvpMovePayload) => void) => {
    moveHandlers.current.add(handler);
    return () => {
      moveHandlers.current.delete(handler);
    };
  }, []);

  const onReject = useCallback((handler: (reason: string | null) => void) => {
    rejectHandlers.current.add(handler);
    return () => {
      rejectHandlers.current.delete(handler);
    };
  }, []);

  const sendResign = useCallback(
    (color: PlayColor) => {
      const gameId = gameIdRef.current;
      if (!syncConfigured || !supabase || !gameId) return;
      void supabase.functions
        .invoke('game-move', { body: { gameId, action: 'resign', color } })
        .then(async ({ error }) => {
          if (!error) return;
          const { missing, reason } = await readInvokeError(error);
          report(
            missing ? GAME_SERVER_MISSING : (reason ?? 'The server did not record the resignation.'),
          );
        })
        .catch(() =>
          report(
            'Your resignation never reached the game server. Check the connection, then resign again.',
          ),
        );
    },
    [report],
  );

  const onResign = useCallback((handler: (color: PlayColor) => void) => {
    resignHandlers.current.add(handler);
    return () => {
      resignHandlers.current.delete(handler);
    };
  }, []);

  const sendFlag = useCallback(
    (color: PlayColor) => {
      const gameId = gameIdRef.current;
      if (!syncConfigured || !supabase || !gameId) return;
      void supabase.functions
        .invoke('game-move', { body: { gameId, action: 'flag', color } })
        .then(async ({ error }) => {
          if (!error) return;
          const { missing, reason } = await readInvokeError(error);
          report(missing ? GAME_SERVER_MISSING : (reason ?? 'The server did not record the clock.'));
        })
        .catch(() =>
          report(
            'Your clock report never reached the game server, so the result is not settled yet.',
          ),
        );
    },
    [report],
  );

  const provideSnapshot = useCallback((provider: (() => PvpSnapshot | null) | null) => {
    snapshotProvider.current = provider;
  }, []);

  const rejoin = useCallback(
    (code: string, role: 'host' | 'guest', control: PvpTimeControl, identity: PvpIdentity) =>
      open(code, role, control, identity),
    [open],
  );

  const sendStart = useCallback((control: PvpTimeControl) => {
    const channel = channelRef.current;
    if (!channel) return;
    send(channel, { type: 'broadcast', event: 'start', payload: { control } });
  }, []);

  const onStart = useCallback((handler: (control: PvpTimeControl) => void) => {
    startHandlers.current.add(handler);
    return () => {
      startHandlers.current.delete(handler);
    };
  }, []);

  return {
    ...state,
    create,
    join,
    leave,
    sendMove,
    onMove,
    onReject,
    sendResign,
    onResign,
    sendFlag,
    sendStart,
    onStart,
    requestSnapshot,
    sendSnapshot,
    onSnapshot,
    onResult,
    provideSnapshot,
    rejoin,
  };
}
