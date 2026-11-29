/**
 * SparringBoard — a canonical theoretical position played out against
 * Stockfish instead of a stored solution line.
 *
 * `mode: 'sparring'` modules use this: the student gets 15 moves to convert
 * (Lucena) or to hold (Philidor, king-and-pawn opposition). Stockfish answers
 * every student move at full strength; the position is judged when the student's
 * move budget runs out or the game ends.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Move } from 'chess.js';
import { Spinner } from './Progress';
import ChessBoardWrapper, { type ChessBoardWrapperHandle } from './ChessBoardWrapper';
import { useStockfish } from '../engine/useStockfish';
import type { SparringSetup } from '../endgames/curriculum';
import './EndgameRoadmap.css';

export interface SparringBoardProps {
  setup: SparringSetup;
  moduleName: string;
  onExit: () => void;
  onComplete?: (success: boolean) => void;
}

type Phase = 'ready' | 'thinking' | 'done';

interface Outcome {
  success: boolean;
  title: string;
  text: string;
}

const ENGINE_DEPTH = 14;
const ENGINE_MOVETIME_MS = 800;
const WIN_THRESHOLD_CP = 300;
const DRAW_HOLD_CP = -200;

export default function SparringBoard({
  setup,
  moduleName,
  onExit,
  onComplete,
}: SparringBoardProps) {
  const boardRef = useRef<ChessBoardWrapperHandle>(null);
  const engine = useStockfish();
  const [phase, setPhase] = useState<Phase>('ready');
  const [fen, setFen] = useState(setup.fen);
  const [userMoves, setUserMoves] = useState(0);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [note, setNote] = useState('Your move.');
  const [attempt, setAttempt] = useState(0);

  const movesRef = useRef(0);
  const scripted = useRef(false);
  const settled = useRef(false);
  const onCompleteRef = useRef(onComplete);
  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  /* Reset here, not only in the cleanup: StrictMode mounts, cleans up and
     mounts again, and a flag left set by the first cleanup would silently
     swallow every move. The hook terminates its own worker on unmount. */
  useEffect(() => {
    settled.current = false;
    return () => {
      boardRef.current?.cancelPlayback();
    };
  }, []);

  const settle = useCallback((next: Outcome) => {
    if (settled.current) return;
    settled.current = true;
    setOutcome(next);
    setPhase('done');
    setNote(next.title);
    onCompleteRef.current?.(next.success);
  }, []);

  const judge = useCallback(async () => {
    setPhase('thinking');
    setNote('Judging the final position…');
    const finalFen = boardRef.current?.getFen() ?? setup.fen;
    try {
      const evaluation = await engine.evaluatePosition(finalFen, 12);
      const userScore = setup.side === 'w' ? evaluation.scoreCp : -evaluation.scoreCp;
      const userMate = setup.side === 'w' ? evaluation.mate : (evaluation.mate ?? 0) * -1;
      const converted = userMate !== null && userMate > 0;
      const success =
        setup.goal === 'win'
          ? converted || userScore >= WIN_THRESHOLD_CP
          : userScore >= DRAW_HOLD_CP;

      if (setup.goal === 'win') {
        settle(
          success
            ? {
                success: true,
                title: 'Converted',
                text: `The position was won inside ${setup.moves} moves.`,
              }
            : {
                success: false,
                title: 'Not converted',
                text: `Fifteen moves went by without a decisive result (${userScore >= 0 ? '+' : ''}${Math.round(userScore / 100 * 10) / 10}).`,
              },
        );
      } else {
        settle(
          success
            ? {
                success: true,
                title: 'Held',
                text: `Fifteen moves of defence and the draw survived.`,
              }
            : {
                success: false,
                title: 'The defence broke',
                text: 'The position was lost inside the fifteen-move budget.',
              },
        );
      }
    } catch {
      settle({
        success: false,
        title: 'The engine stopped',
        text: 'The final position could not be judged. Try again.',
      });
    }
  }, [engine, settle, setup]);

  const finishFromBoard = useCallback(() => {
    const game = boardRef.current?.getGame();
    if (!game) return;
    if (game.isCheckmate()) {
      const userDeliveredMate = game.turn() !== setup.side;
      settle(
        userDeliveredMate
          ? { success: true, title: 'Checkmate', text: 'The position was converted.' }
          : {
              success: false,
              title: 'Checkmate',
              text: 'The defence was mated before the move budget ran out.',
            },
      );
      return;
    }
    if (game.isDraw() || game.isStalemate() || game.isThreefoldRepetition()) {
      settle(
        setup.goal === 'draw'
          ? { success: true, title: 'Drawn', text: 'The draw was held.' }
          : {
              success: false,
              title: 'Drawn',
              text: 'The winning position slipped to a draw.',
            },
      );
      return;
    }
    void judge();
  }, [judge, settle, setup.goal, setup.side]);

  const reply = useCallback(
    async (movesPlayed: number) => {
      setPhase('thinking');
      setNote('Stockfish is thinking…');
      const game = boardRef.current?.getGame();
      if (!game) return;
      let uci: string | null = null;
      try {
        const evaluation = await engine.evaluateWithin(
          game.fen(),
          ENGINE_DEPTH,
          1,
          ENGINE_MOVETIME_MS,
        );
        uci = evaluation.bestMove;
      } catch {
        settle({
          success: false,
          title: 'The engine stopped',
          text: 'Stockfish could not answer. Try again.',
        });
        return;
      }
      if (!uci) {
        finishFromBoard();
        return;
      }
      scripted.current = true;
      try {
        await boardRef.current?.playMoves([uci], { intervalMs: 250 });
      } finally {
        scripted.current = false;
      }
      const after = boardRef.current?.getGame();
      if (!after) return;
      setFen(after.fen());
      if (after.isGameOver()) {
        finishFromBoard();
        return;
      }
      setPhase('ready');
      setNote(
        movesPlayed >= setup.moves
          ? 'Move budget reached.'
          : `Your move — ${setup.moves - movesPlayed} left.`,
      );
    },
    [engine, finishFromBoard, settle, setup.moves],
  );

  const handleMove = useCallback(
    (move: Move) => {
      if (scripted.current || settled.current || phase !== 'ready') return;
      void move;
      const game = boardRef.current?.getGame();
      if (!game) return;
      const played = movesRef.current + 1;
      movesRef.current = played;
      setUserMoves(played);
      setFen(game.fen());

      if (game.isGameOver()) {
        finishFromBoard();
        return;
      }
      if (played >= setup.moves) {
        void judge();
        return;
      }
      void reply(played);
    },
    [finishFromBoard, judge, phase, reply, setup.moves],
  );

  const retry = useCallback(() => {
    settled.current = false;
    movesRef.current = 0;
    scripted.current = false;
    boardRef.current?.cancelPlayback();
    boardRef.current?.reset(setup.fen);
    setFen(setup.fen);
    setUserMoves(0);
    setOutcome(null);
    setPhase('ready');
    setNote('Your move.');
    setAttempt((value) => value + 1);
  }, [setup.fen]);

  const turn = fen.split(' ')[1] === 'w' ? 'White' : 'Black';
  const interactive = phase === 'ready' && !outcome && fen.split(' ')[1] === setup.side;
  const engineError =
    engine.status === 'error' ? `Engine error: ${engine.error ?? 'unavailable'}` : null;

  return (
    <section className="egr-spar" aria-label="Sparring position">
      <header className="egr-spar__head">
        <p className="et-eyebrow">Sparring · {moduleName}</p>
        <h2 className="egr-spar__title">
          {setup.goal === 'win' ? 'Win the position' : 'Hold the draw'}
        </h2>
        <p className="egr-spar__brief">{setup.brief}</p>
      </header>

      <div className="egr-spar__layout">
        <div className={`egr-spar__board${outcome ? (outcome.success ? ' is-good' : ' is-bad') : ''}`}>
          <ChessBoardWrapper
            key={attempt}
            ref={boardRef}
            fen={setup.fen}
            orientation={setup.side === 'w' ? 'white' : 'black'}
            interactive={interactive}
            highlightLastMove
            onMove={handleMove}
          />
        </div>

        <aside className="egr-spar__panel" aria-label="Sparring status">
          <p className="egr-spar__goal">
            <span className={`egr-chip egr-chip--${setup.goal}`}>
              {setup.goal === 'win' ? 'Win' : 'Draw'}
            </span>
            <span className="egr-spar__side">You play {setup.side === 'w' ? 'White' : 'Black'}</span>
          </p>

          <div className="egr-spar__meter">
            <span className="egr-spar__meter-label">
              Move <strong>{userMoves}</strong> of {setup.moves}
            </span>
            <span
              className="egr-bar"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={setup.moves}
              aria-valuenow={userMoves}
              aria-label="Moves played"
            >
              <span style={{ width: `${(userMoves / setup.moves) * 100}%` }} />
            </span>
          </div>

          <p className={`et-status et-status--${outcome ? (outcome.success ? 'good' : 'bad') : 'idle'}`} role="status">
            {outcome ? (outcome.success ? '✓ ' : '✕ ') : phase === 'thinking' ? '◌ ' : '● '}
            {note}
          </p>

          <p className="egr-spar__turn">
            {outcome ? 'Position finished.' : `${turn} to move.`}
            {engine.status === 'loading' ? (
              <>
                {' '}
                <Spinner size="sm" />
                Starting Stockfish
              </>
            ) : engineError ? (
              ` ${engineError}`
            ) : null}
          </p>

          {outcome ? (
            <div className="egr-spar__result">
              <p className="egr-spar__result-title">{outcome.title}</p>
              <p className="egr-spar__result-copy">{outcome.text}</p>
              <div className="egr-spar__actions">
                <button type="button" className="button" onClick={retry}>
                  Try again
                </button>
                <button type="button" className="button button--ghost" onClick={onExit}>
                  Back to roadmap
                </button>
              </div>
            </div>
          ) : (
            <div className="egr-spar__actions">
              <button type="button" className="button button--ghost" onClick={retry}>
                Restart position
              </button>
              <button type="button" className="button button--ghost" onClick={onExit}>
                Back
              </button>
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}
