import { useCallback, useEffect, useRef, useState } from 'react';
import {
  cancelMatch,
  findMatch,
  matchmakingKey,
  publishRoom,
  shareableAvatar,
  withdrawRoom,
} from '../../play/matchmaking.ts';
import { clearSentChallenges } from '../../sync/challenges.ts';
import { useLobbyPresence } from '../../play/lobbyPresence.ts';
import { Flag } from '../Flag';
import { bonusTypeLabel, pvpTimeControlLabel, type PvpTimeControl } from '../../play/pvp.ts';
import { useLocalPvp } from '../../play/useLocalPvp.ts';
import { enqueuePremove, resolvePremoveQueue, type Premove } from '../../play/premove.ts';
import type { OnlineRoomApi, PvpSnapshot } from '../../play/pvpOnline.ts';
import { clearPvpSession, savePvpSession } from '../../play/pvpSession.ts';
import { savePlayedGame } from '../../play/gameStore.ts';
import { buildPgn, STANDARD_START_FEN } from '../../play/pgn.ts';
import type { ColorChoice, PlayColor, PlayedGameRecord } from '../../play/types.ts';
import { PvpGameView } from './PvpGameView';
import { playerDisplayName } from '../../profile/playerProfile.ts';
import { usePlayerProfile } from '../../profile/usePlayerProfile.ts';
import { useTitleState } from '../../play/titleStore.ts';
import { applyServerRating, ratingForSeconds, useRatingsMap } from '../../play/ratingStore.ts';
import { categoryForSeconds } from '../../play/customRating.ts';

/**
 * Online PvP: one room code, two browsers.
 *
 * The lobby hands the live room object up to the section once both seats are
 * present; the room itself mirrors the board and forwards every own move — with
 * the position and both clock readings — to the other client.
 */

/**
 * How long a board that unmounts waits before its leave is sent.
 *
 * Long enough to outlast React's development double mount and a re-render that
 * swaps the room out for a frame, short enough that a player who navigated away
 * has been reported by the time anyone looks at the game.
 */
const TEARDOWN_GRACE_MS = 1500;

/**
 * How often a board tells the server it is still here.
 *
 * The same call settles the other seat once that seat has been stamped gone
 * past the server's grace, so this is what turns a closed tab into a recorded
 * loss within a few seconds instead of a clock running to zero.
 */
const GAME_SYNC_MS = 5000;
export function PvpOnlineLobby({
  room,
  control,
  color = 'random',
  autoCreate = false,
  matchmaking = false,
  hostCode,
  joinCode,
  onStart,
  onCancelSearch,
}: {
  /** White = host the room, Black = join one, random = show both. */
  color?: ColorChoice;
  /** Quick-pair: create the room on arrival instead of asking again. */
  autoCreate?: boolean;
  /** Quick pair proper: ask the server for a stranger on this clock. */
  matchmaking?: boolean;
  /** A challenge this player sent: the room to sit in while it is answered. */
  hostCode?: string;
  /** A challenge this player accepted: the room to join. */
  joinCode?: string;
  /** Back to the hub when a search is abandoned. */
  onCancelSearch?: () => void;
  /** The room outlives this lobby: it is owned by the section, so starting the
      game does not close the channel the game is about to use. */
  room: OnlineRoomApi;
  control: PvpTimeControl | null;
  /** Only the control travels: the room is read live by the section. */
  onStart: (args: { control: PvpTimeControl }) => void;
}) {
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const profile = usePlayerProfile();
  const titles = useTitleState();
  const ratings = useRatingsMap();
  const identity = {
    name: playerDisplayName(profile) || 'Player',
    /* The rating the room plays at, so both seats read the same numbers. */
    elo:
      (control ? ratingForSeconds(ratings, control.initialSeconds, control.untimed) : 0) ||
      profile.elo,
    /* The base64 picture stays on this device: only its bucket URL may be
       queued or shown to the other seat. */
    avatar: shareableAvatar(profile.avatar),
    country: profile.country ?? null,
    title: titles.worn,
  };

  /* A guest typing a code that nobody is hosting joins an empty channel, so
     presence never arrives. Say so after a short grace period instead of
     leaving the host's "share this code" copy on a room that does not exist. */
  /* Quick pair: the tile the player just pressed opens the room here, so the
     lobby never asks them to press Create as well. A room that is already open
     (or still connecting) is left alone. */
  useEffect(() => {
    if (!autoCreate || matchmaking || !control) return;
    if (room.code || room.status !== 'idle') return;
    room.create(control, identity);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoCreate, matchmaking, control, room.code, room.status]);

  /* Leaving a room retires the invitation that pointed at it, so a friend never
     accepts a knock into an empty lobby. */
  useEffect(() => {
    if (!hostCode) return;
    return () => {
      void clearSentChallenges();
    };
  }, [hostCode]);

  /* A challenge already named its room: the sender waits in it, the receiver
     joins it, and both land in the same lobby without typing a code. */
  useEffect(() => {
    if (matchmaking || !control) return;
    if (room.code || room.status !== 'idle') return;
    if (hostCode) {
      room.create(control, identity, hostCode);
      return;
    }
    if (joinCode) room.join(joinCode, control, identity);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchmaking, hostCode, joinCode, control, room.code, room.status]);

  /* Quick pair: the server claims the longest-waiting player on this clock, or
     queues us as the waiting one. A match found this way names the room, so
     both browsers end up in the same channel without either typing a code. */
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchStarted = useRef(false);
  const online = useLobbyPresence();

  useEffect(() => {
    if (!matchmaking || !control) return;
    if (room.code || room.status !== 'idle') return;
    if (searchStarted.current) return;
    searchStarted.current = true;
    let alive = true;
    setSearching(true);
    void findMatch(matchmakingKey(control), identity).then(({ match, error }) => {
      if (!alive) return;
      setSearching(false);
      if (error || !match) {
        setSearchError(error ?? 'No match could be made.');
        return;
      }
      if (match.role === 'host') room.create(control, identity, match.code);
      else room.join(match.code, control, identity);
    });
    return () => {
      /* React re-runs this effect once on mount in development; the latch has
         to release, or the second run would decline to search and the screen
         would sit on a promise nobody is listening to. */
      alive = false;
      searchStarted.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchmaking, control, room.code, room.status]);

  /* A room with an empty seat is exactly what a searcher is looking for, so a
     host keeps its room in the list quick pair reads — refreshed while the tab
     is open, withdrawn the moment the seat fills or the host leaves. Challenge
     rooms are left out: they are for one named friend, not whoever asks first. */
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const controlKey = control ? matchmakingKey(control) : null;

  useEffect(() => {
    const code = room.code;
    /* `room.gameId` is the seat: the room must not be listed until the server
       has created it, or a quick-pair guest can be handed a code whose game
       row does not exist yet and `join_game` would refuse. */
    if (!code || !room.gameId || room.role !== 'host' || hostCode || joinCode || !controlKey) {
      return;
    }
    if (room.opponentHere) {
      void withdrawRoom(code);
      return;
    }
    void publishRoom(code, controlKey, identityRef.current);
    const timer = window.setInterval(() => {
      void publishRoom(code, controlKey, identityRef.current);
    }, 45_000);
    return () => {
      window.clearInterval(timer);
      void withdrawRoom(code);
    };
  }, [room.code, room.gameId, room.role, room.opponentHere, controlKey, hostCode, joinCode]);

  const [noHost, setNoHost] = useState(false);
  useEffect(() => {
    setNoHost(false);
    if (!room.code || room.role !== 'guest' || room.opponentHere) return;
    const timer = window.setTimeout(() => setNoHost(true), 4000);
    return () => window.clearTimeout(timer);
  }, [room.code, room.role, room.opponentHere]);

  /* A code left behind by a closed tab is a room nobody can join and a live
     game nobody is in, so the host's departure is reported. It is retired
     rather than stamped: nothing has been played here and no board is open, so
     there is no reconnection to hold the room open for.

     Only `pagehide` is caught: this lobby also unmounts the moment the game
     starts, and that is not a departure. The board reports its own. */
  useEffect(() => {
    const gameId = room.gameId;
    if (!gameId) return;
    const gone = () => {
      if (!room.over) room.abandonOnExit(gameId);
    };
    window.addEventListener('pagehide', gone);
    return () => window.removeEventListener('pagehide', gone);
  }, [room.gameId, room.over, room.abandonOnExit]);

  /* Whichever side presses start, the other one starts too, on the same
     control — otherwise one player sits in the lobby while the other's clock
     is already running. */
  const startRef = useRef(onStart);
  startRef.current = onStart;
  useEffect(
    () =>
      room.onStart((incoming) => {
        /* A room that failed to seat has no game behind it to start. */
        if (room.status === 'error') return;
        startRef.current({ control: incoming });
      }),
    [room.onStart, room.status],
  );

  if (!control) {
    return (
      <p className="pvp-online__hint">
        Pick a time control below first; the room adopts it.
      </p>
    );
  }

  return (
    <div className="pvp-online">
      {matchmaking ? (
        <div className="pvp-search" role="status">
          <div className="pvp-search__head">
            <span
              className={`pvp-search__pulse${room.opponentHere ? ' is-found' : ''}`}
              aria-hidden="true"
            />
            <p className="pvp-search__title">
              {searching
                ? 'Finding you an opponent…'
                : room.opponentHere
                  ? 'Opponent found'
                  : searchError || room.status === 'error'
                    ? 'The search could not start'
                    : 'Waiting for an opponent…'}
            </p>
            <span className="pvp-search__clock">{pvpTimeControlLabel(control)}</span>
          </div>
          <p className="pvp-search__hint">
            {searchError
              ? `${pvpTimeControlLabel(control)} · the search stopped`
              : `${
                  online.ready
                    ? `${online.count} ${online.count === 1 ? 'player' : 'players'} online right now`
                    : 'Checking who is online…'
                } · ${
                  room.opponentHere
                    ? 'ready when you are'
                    : 'looking for an open room first, then listing yours — stay on this screen'
                }`}
          </p>
          {searchError ? (
            <p className="pvp-error" role="alert">
              {searchError}
            </p>
          ) : null}
          {!room.opponentHere ? (
            <button
              type="button"
              className="play-action"
              onClick={() => {
                void cancelMatch();
                room.leave();
                onCancelSearch?.();
              }}
            >
              Cancel search
            </button>
          ) : null}
        </div>
      ) : null}
      <div
        className="pvp-online__row"
        style={matchmaking ? { display: 'none' } : undefined}
      >
        {color !== 'b' ? (
          <button
            type="button"
            className="secondary-btn"
            onClick={() => room.create(control, identity)}
            disabled={room.status === 'connecting' || room.status === 'waiting'}
          >
            Create a room
          </button>
        ) : null}
        {color === 'random' ? <span className="pvp-online__or">or</span> : null}
        {color !== 'w' ? (
        <label className="pvp-online__join">
          <span className="visually-hidden">Room code</span>
          <input
            type="text"
            placeholder="Room code"
            value={code}
            maxLength={8}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
          />
          <button
            type="button"
            className="play-action"
            onClick={() => room.join(code, control, identity)}
            disabled={code.trim().length < 4}
          >
            Join
          </button>
        </label>
        ) : null}
      </div>
      <p
        className="pvp-online__hint"
        style={matchmaking ? { display: 'none' } : undefined}
      >
        {color === 'w'
          ? 'You asked for White: create a room and share its code.'
          : color === 'b'
            ? 'You asked for Black: join a room someone shares with you.'
            : 'The host plays White; a guest who joins the code plays Black. A room you create is listed, so a quick-pair player can take the empty seat.'}
      </p>

      {room.code ? (
        <div className="pvp-online__room" role="status">
          <p className="pvp-online__code">
            Room <strong>{room.code}</strong> · {pvpTimeControlLabel(control)}
            {control.untimed ? null : ` · ${bonusTypeLabel(control.bonusType)}`}
          </p>
          <p className="pvp-online__hint">
            {room.status === 'error'
              ? room.error
              : room.status === 'connecting'
                ? 'Connecting…'
                : room.opponentHere
                  ? (
                      <>
                        <Flag code={room.opponent?.country} size="sm" />{' '}
                        {room.opponent?.name ?? 'Your opponent'} is here — you play{' '}
                        {room.role === 'host' ? 'White' : 'Black'}.
                      </>
                    )
                  : room.role === 'guest'
                    ? 'Waiting for the host to answer…'
                    : matchmaking
                      ? `Searching for an opponent on ${pvpTimeControlLabel(control)}…`
                      : 'Share the code — waiting for your opponent…'}
          </p>
          {noHost ? (
            <p className="pvp-error" role="alert">
              {matchmaking
                ? 'That opponent left before the game began. Start another search.'
                : `No host answered for room ${room.code}. Check the code with whoever shared it, or create a room of your own.`}
            </p>
          ) : null}
          <div className="pvp-online__actions">
            <button
              type="button"
              className="play-action pvp-online__copy"
              onClick={() => {
                void navigator.clipboard?.writeText(room.code ?? '').then(() => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1800);
                });
              }}
            >
              {copied ? 'Copied' : 'Copy code'}
            </button>
            {room.opponentHere && !room.error ? (
              <button
                type="button"
                className="primary-btn"
                onClick={() => {
                  room.sendStart(control);
                  onStart({ control });
                }}
              >
                Start the game
              </button>
            ) : null}
            <button
              type="button"
              className="play-action"
              onClick={() => {
                void cancelMatch();
                /* A waiting room with nobody in it is not a live game. */
                room.abandon();
                room.leave();
              }}
            >
              Leave room
            </button>
          </div>
        </div>
      ) : room.error ? (
        <p className="pvp-error" role="alert">
          {room.error}
        </p>
      ) : null}
    </div>
  );
}

/** The online board: the playing room's layout, locked to this screen's side. */
export function PvpOnlineRoom({
  room,
  control,
  onExit,
  onReview,
}: {
  room: OnlineRoomApi;
  control: PvpTimeControl;
  onExit: () => void;
  /** Sends the archived game to the Review tab. */
  onReview?: (gameId: string) => void;
}) {
  const profile = usePlayerProfile();
  const titles = useTitleState();
  const ratings = useRatingsMap();
  const ownRating = ratingForSeconds(ratings, control.initialSeconds, control.untimed);
  const ownerSide: PlayColor = room.color ?? (room.role === 'host' ? 'w' : 'b');
  /* Fixed orientation: an online game must not flip the board under you. */
  const game = useLocalPvp({ ...control, autoFlip: false, ownerSide });
  const sentPlyRef = useRef(0);
  /* The last ply whose clock came from the server. Adoption only ever moves
     forward: a stale or repeated reading cannot rewind a clock. */
  const adoptedPlyRef = useRef(0);
  /* Set when the server refused a move: the next snapshot wins even if it is
     not ahead of this board. */
  const resyncRef = useRef(false);
  const gameRef = useRef(game);
  gameRef.current = game;
  /* What the teardown needs, captured on every render: a cleanup closure would
     see its own render's values, and by the time this board unmounts the room
     hook above it may already have been reset. */
  const teardownRef = useRef<{ gameId: string | null; over: boolean; live: boolean }>({
    gameId: null,
    over: false,
    live: false,
  });
  teardownRef.current = {
    gameId: room.gameId,
    over: room.over,
    /* Nothing to forfeit when the room never opened, or when the game is
       already settled. */
    live: room.opened !== null && game.state.status !== 'finished',
  };
  /* The player has already chosen to leave, so the teardown must not report the
     same departure a second time. */
  const leftRef = useRef(false);
  /* A room opened mid-game — a rejoin — starts from the game Postgres already
     has: an empty board here would refuse the first move and leave the other
     side waiting on a position this client does not know. */
  const openedRef = useRef(false);
  useEffect(() => {
    if (openedRef.current) return;
    const opened = room.opened;
    if (!opened || opened.ply === 0) return;
    openedRef.current = true;
    if (gameRef.current.restore(opened)) {
      sentPlyRef.current = opened.ply;
      adoptedPlyRef.current = opened.ply;
    }
  }, [room.opened]);

  /* Premoves are this player's intentions, queued while the opponent thinks and
     played the instant their move lands. They never reach the server until they
     fire: the move that goes out is an ordinary `game-move`. */
  const [premoves, setPremoves] = useState<Premove[]>([]);

  const queuePremove = useCallback((move: Premove | null) => {
    setPremoves((current) => {
      if (!move) return current.length ? [] : current;
      return enqueuePremove(current, move) ?? current;
    });
  }, []);

  useEffect(() => {
    setPremoves([]);
  }, [room.code]);

  /* Fire the head of the queue the moment the opponent's move leaves our turn.
     One premove per reply: the next entry was queued on the assumption this one
     would be played, so it waits for the next move to land. A head that is no
     longer legal cancels the rest of the chain. */
  useEffect(() => {
    const state = game.state;
    if (state.status !== 'playing') {
      if (premoves.length) setPremoves([]);
      return;
    }
    if (state.turn !== ownerSide || premoves.length === 0) return;

    const resolution = resolvePremoveQueue({
      fen: state.fen,
      queue: premoves,
      playerColor: ownerSide,
      turn: state.turn,
      status: 'playing',
    });
    setPremoves(resolution.remaining);
    if (resolution.move) {
      gameRef.current.playMove(
        resolution.move.from,
        resolution.move.to,
        resolution.move.promotion,
      );
    }
  }, [game.state, ownerSide, premoves]);

  /* Seed the counter so a reconnect does not replay the whole move list. */
  useEffect(() => {
    sentPlyRef.current = game.state.sans.length;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Remember the room, so leaving the board (or the tab) still offers a way
     back to the same game. The row id goes with it: a reloaded tab has to be
     able to say "this seat is here" before any board is open. */
  useEffect(() => {
    if (!room.code || !room.role) return;
    savePvpSession({
      code: room.code,
      role: room.role,
      control,
      startedAt: Date.now(),
      gameId: room.gameId ?? undefined,
    });
  }, [room.code, room.role, room.gameId, control]);

  /* The other side can ask for the game as it stands: this is what a rejoining
     client rebuilds from. */
  useEffect(() => {
    room.provideSnapshot((): PvpSnapshot => {
      const current = gameRef.current;
      return {
        sans: current.state.sans,
        fen: current.state.fen,
        whiteTimeMs: Math.round(current.clock.whiteMs),
        blackTimeMs: Math.round(current.clock.blackMs),
        ply: current.state.sans.length,
        status: current.state.status === 'finished' ? 'finished' : 'playing',
        result: current.state.result,
        reason: current.state.reason,
        flaggedColor: current.state.flaggedColor,
        startedAt: current.state.startedAt,
      };
    });
    return () => room.provideSnapshot(null);
  }, [room.provideSnapshot]);

  /* Ask for the game once the channel is up; the seat that stayed answers. */
  useEffect(() => {
    if (!room.opponentHere) return;
    const timer = window.setTimeout(() => room.requestSnapshot(), 600);
    return () => window.clearTimeout(timer);
  }, [room.requestSnapshot, room.opponentHere]);

  /* Adopt the game when we are behind it — which is exactly the state a
     rejoin, or a reconnect, leaves us in. */
  useEffect(
    () =>
      room.onSnapshot((snapshot) => {
        const current = gameRef.current;
        const behind = snapshot.ply > current.state.sans.length;
        const ended = snapshot.status === 'finished' && current.state.status !== 'finished';
        /* After a refusal the server's game is the one to keep, even when it is
           level with or behind this board. */
        const forced = resyncRef.current;
        if (!forced && snapshot.ply < current.state.sans.length) return;
        if (!forced && !behind && !ended) return;
        resyncRef.current = false;
        if (current.restore(snapshot)) {
          sentPlyRef.current = snapshot.sans.length;
          adoptedPlyRef.current = snapshot.sans.length;
        }
      }),
    [room.onSnapshot]
  );

  /* Own moves go out with the position and both clock readings. */
  useEffect(() => {
    const { sans, lastMove, fen } = game.state;
    if (sans.length === 0 || sans.length <= sentPlyRef.current || !lastMove) return;

    const mover: PlayColor = sans.length % 2 === 1 ? 'w' : 'b';
    if (mover !== ownerSide) return;

    sentPlyRef.current = sans.length;
    const clock = gameRef.current.clock;
    void room
      .sendMove({
        move: { from: lastMove.from, to: lastMove.to },
        fen,
        whiteTimeMs: Math.round(clock.whiteMs),
        blackTimeMs: Math.round(clock.blackMs),
        serverTimestamp: Date.now(),
        ply: sans.length,
        color: mover,
      })
      .then((snapshot) => {
        if (!snapshot) return;
        /* The clocks the server wrote with this move. Guarded by ply so a reply
           that arrives late, or twice, cannot set the clocks back to a reading
           the game has already moved past. */
        if (snapshot.ply <= adoptedPlyRef.current) return;
        adoptedPlyRef.current = snapshot.ply;
        gameRef.current.adopt(snapshot.whiteTimeMs, snapshot.blackTimeMs);
      });
  }, [game.state, ownerSide, room.sendMove]);

  /*
   * The opponent's move, applied only when it is the move we are expecting.
   *
   * Both clocks are taken from the message: the function measured them when it
   * wrote the position, so its two numbers are the only readings the two boards
   * can agree on. A board that keeps its own reading instead drifts from the
   * other one by the round trip on every move.
   */
  useEffect(
    () =>
      room.onMove((payload) => {
        const current = gameRef.current;
        /* Our own move comes back here too; its clock is adopted from the
           reply to the request, which arrives first and with the same numbers. */
        if (payload.color === ownerSide) return;
        if (payload.ply !== current.state.sans.length + 1) return;
        const applied = current.playMove(
          payload.move.from,
          payload.move.to,
          payload.move.promotion,
          { remote: true },
        );
        if (!applied) return;
        sentPlyRef.current = payload.ply;
        if (payload.ply > adoptedPlyRef.current) {
          adoptedPlyRef.current = payload.ply;
          current.adopt(payload.whiteTimeMs, payload.blackTimeMs);
        }
      }),
    [ownerSide, room.onMove],
  );

  /* A move the server refused never happened, so this board cannot keep it.
     It is not unpicked here: the room has already asked for the server's game,
     and the next snapshot wins even though it is level with or behind this
     board. One authority for the position, instead of a local edit of it. */
  useEffect(
    () =>
      room.onReject(() => {
        resyncRef.current = true;
        /* The position moved under the queue, so what was chosen for it no
           longer applies. */
        setPremoves([]);
      }),
    [room.onReject],
  );

  /* The server pays the rating (`finish_game`), so this screen no longer calls
     `applyRatedGame`: it adopts the result the game-move function broadcast,
     ends the board from the authoritative snapshot if the local one has not
     noticed, and mirrors the paid number into the local rows for display.

     The key is the room plus the server's start time, so a rejoin or a repeated
     broadcast cannot count the same game twice. */
  const ratedRef = useRef<string | null>(null);
  const [ratingMove, setRatingMove] = useState<{ delta: number; after: number } | null>(null);
  useEffect(() => {
    if (control.untimed) return;
    return room.onResult((payload) => {
      const current = gameRef.current;
      if (payload.snapshot.status === 'finished' && current.state.status !== 'finished') {
        current.restore(payload.snapshot);
      }

      const side = ownerSide === 'w' ? payload.ratings?.white : payload.ratings?.black;
      if (!side || typeof side.after !== 'number') return;

      const key = `${room.code}:${payload.snapshot.startedAt}`;
      if (ratedRef.current === key) return;
      ratedRef.current = key;

      const delta = typeof side.delta === 'number' ? side.delta : 0;
      /* The server's stamp of the row it paid, so a later read can tell this
         result from an older one without consulting the device clock. */
      const stamp = typeof side.updated_at === 'string' ? Date.parse(side.updated_at) : null;
      setRatingMove({ delta, after: side.after });
      void applyServerRating({
        category: categoryForSeconds(control.initialSeconds),
        rating: side.after,
        delta,
        serverUpdatedAt: stamp !== null && Number.isFinite(stamp) ? stamp : null,
      });
    });
  }, [room.onResult, room.code, ownerSide, control.initialSeconds, control.untimed]);

  /* A finished game has nothing left to rejoin. */
  useEffect(() => {
    if (game.state.status === 'finished') clearPvpSession();
  }, [game.state.status]);

  /* An online game is archived like any other, so it can be looked over, filed
     under an event and sent to Review afterwards. The key is the room plus the
     start time, so a rejoin never writes a second copy of the same game. */
  const archivedRef = useRef<string | null>(null);
  const [savedGameId, setSavedGameId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  useEffect(() => {
    const state = game.state;
    if (state.status !== 'finished' || !state.result) return;
    const key = `${room.code ?? 'room'}:${state.startedAt}`;
    if (archivedRef.current === key) return;
    archivedRef.current = key;

    const endedAt = state.endedAt ?? Date.now();
    const selfName = playerDisplayName(profile) || 'Player';
    const opponentName = room.opponent?.name ?? 'Opponent';
    const selfElo = ownRating || profile.elo;
    const opponentElo = room.opponent?.elo || 1200;
    const white = ownerSide === 'w' ? selfName : opponentName;
    const black = ownerSide === 'w' ? opponentName : selfName;
    const pgn = buildPgn(
      {
        white,
        black,
        result: state.result,
        date: endedAt,
        timeControl: control.untimed
          ? '-'
          : `${control.initialSeconds}+${control.bonusSeconds}`,
        whiteElo: ownerSide === 'w' ? selfElo : opponentElo,
        blackElo: ownerSide === 'w' ? opponentElo : selfElo,
        startingFen: STANDARD_START_FEN,
        event: 'Online game',
        site: 'Playing Lab',
      },
      state.sans,
    );
    const record: PlayedGameRecord = {
      game_id: `pvp-${key}`,
      opponent_id: opponentName.toLowerCase().replace(/\s+/g, '-'),
      opponent_name: opponentName,
      opponent_elo: opponentElo,
      opponent_kind: 'general',
      player_color: ownerSide,
      result: state.result,
      reason: state.reason ?? 'checkmate',
      pgn,
      sans: [...state.sans],
      initial_seconds: control.initialSeconds,
      increment_seconds: control.bonusSeconds,
      started_at: state.startedAt,
      ended_at: endedAt,
      duration_seconds: Math.max(1, Math.round((endedAt - state.startedAt) / 1000)),
      final_fen: state.fen,
      starting_fen: STANDARD_START_FEN,
      board_orientation: ownerSide === 'w' ? 'white' : 'black',
      time_control_id: pvpTimeControlLabel(control),
    };

    void savePlayedGame(record)
      .then(() => setSavedGameId(record.game_id))
      .catch(() => setSaveError('This game could not be saved to your history.'));
  }, [game.state, control, ownerSide, profile, room.code, room.opponent, ownRating]);

  /* A local flag is only this client's reading of the clock. Tell the server,
     which re-checks it before ending the game and paying the result. Fires once
     per flagged game: the finished state does not change again. */
  const flaggedRef = useRef<string | null>(null);
  useEffect(() => {
    const state = game.state;
    /* A room that turned out to be gone has no clock left to report: the only
       thing a flag would add is a refusal that overwrites the one message that
       matters. */
    if (room.over || state.status !== 'finished' || state.reason !== 'timeout') return;
    const key = `${room.code}:${state.startedAt}`;
    if (flaggedRef.current === key) return;
    flaggedRef.current = key;
    room.sendFlag(state.flaggedColor ?? (state.result === '1-0' ? 'b' : 'w'));
  }, [game.state, room.code, room.sendFlag, room.over]);

  /* Only the side that owns it may resign, and the other client is told. */
  useEffect(
    () =>
      room.onResign((color) => {
        const current = gameRef.current;
        if (color === ownerSide) return;
        current.resign(color);
      }),
    [ownerSide, room.onResign]
  );

  /*
   * Closing the tab, or leaving this screen for another one, is walking out of
   * the game too — but it is only a departure, not a result.
   *
   * A refresh fires `pagehide` exactly as a close does, so the seat is stamped
   * gone and the game is left running: the first call the reloaded tab makes
   * clears the stamp, and the board below is that call. A seat that really is
   * gone is forfeited by the other seat's next poll, past the server's grace.
   *
   * `pagehide` is the last moment a closing tab gets, so that one is sent at
   * once on a request that outlives the page. A board that only unmounts waits
   * out `TEARDOWN_GRACE_MS`, because unmounting is also what React's development
   * double mount and the layout's transients look like — and a board that comes
   * back cancels it.
   */
  useEffect(() => {
    room.cancelScheduledDepart();

    const gone = () => {
      const { gameId, over, live } = teardownRef.current;
      if (!gameId || over || !live || leftRef.current) return;
      room.departAfter(gameId, 0);
    };

    window.addEventListener('pagehide', gone);
    return () => {
      window.removeEventListener('pagehide', gone);
      const { gameId, over, live } = teardownRef.current;
      if (!gameId || over || !live || leftRef.current) return;
      room.departAfter(gameId, TEARDOWN_GRACE_MS);
    };
  }, [room.departAfter, room.cancelScheduledDepart]);

  /* The board's side of the same bargain: keep telling the server this seat is
     here, and let the same call settle the other seat if it is not. The reply
     is also how a board finds out its room was retired under it. */
  useEffect(() => {
    if (game.state.status !== 'playing' || room.over) return;
    room.syncGame();
    const timer = window.setInterval(() => room.syncGame(), GAME_SYNC_MS);
    return () => window.clearInterval(timer);
  }, [game.state.status, room.over, room.syncGame]);

  /* The panel below replaces the board, but the clock behind it keeps running:
     a room that is gone has none to run, and the flag it would raise is about a
     game the server no longer has. */
  useEffect(() => {
    if (room.over) game.pause();
  }, [room.over, game.pause]);

  /* Walking out of the board hands the room to the server: a game with moves
     on the board is a forfeit it records against this seat, a room nobody ever
     joined is retired. Only the fact of leaving goes out here. */
  const exit = () => {
    leftRef.current = true;
    /* A room whose game already ended has nothing left for the server to
       settle, and asking again would be a second report of a result. */
    const { over, live } = teardownRef.current;
    if (!over && live) room.abandon();
    onExit();
  };

  /* A rejoin whose game could not be read has no position to show. The starting
     arrangement would look like a game and invite moves into a game this client
     knows nothing about. A room that has ended gets its own heading: nothing
     failed there, the game is simply over — and that includes a board that was
     already open when the room was retired, which has nothing playable left. */
  if (room.over || (room.status === 'error' && room.opened === null)) {
    return (
      <div className="play-empty-state">
        <p className="play-eyebrow">Online game</p>
        <h2>{room.over ? 'This game is over' : 'The room could not be read'}</h2>
        <p>{room.error}</p>
        <button type="button" className="primary-btn" onClick={exit}>
          Back to Play
        </button>
      </div>
    );
  }

  return (
    <PvpGameView
      game={game}
      control={control}
      code={room.code ?? ''}
      ownSide={ownerSide}
      premoves={premoves}
      onPremove={queuePremove}
      self={{
        name: playerDisplayName(profile) || 'Player',
        elo: ownRating || profile.elo,
        avatar: profile.avatar,
        country: profile.country ?? null,
        title: titles.worn,
      }}
      opponent={room.opponent}
      error={room.error}
      ratingMove={ratingMove}
      savedGameId={savedGameId}
      saveError={saveError}
      onReview={onReview}
      onResign={() => {
        gameRef.current.resign(ownerSide);
        room.sendResign(ownerSide);
      }}
      onExit={exit}
    />
  );
}
