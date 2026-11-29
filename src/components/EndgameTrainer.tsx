/**
 * EndgameTrainer — one module of the endgame curriculum.
 *
 * Data shape: a single module from `endgame_curriculum_puzzles.json`
 * (`tiers[].modules[]`). `puzzles[].moves` is the Lichess UCI sequence:
 * `moves[0]` is the opponent's setup move, then alternating solution and
 * defender replies. The defender's moves are played by the board, never by the
 * student, so only the solver ever moves a piece.
 *
 * Validation is sequence-based, per the Lichess convention: the student's move
 * must equal the next expected UCI token. A legal but different move is a
 * losing move for this position, so the pieces are restored and the status
 * turns red. An illegal move never reaches chess.js — the board reports it and
 * snaps the piece back itself.
 *
 * Styling: this app has no Tailwind build, so the component styles itself from
 * the shared tokens in `EndgameTrainer.css` (`--panel`, `--line`, `--accent`),
 * which keeps it inside the active theme and accent like every other surface.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { Chess, type Move } from 'chess.js';
import ChessBoardWrapper, {
  type ChessBoardWrapperHandle,
} from './ChessBoardWrapper';
import { playTone } from '../play/audio/soundManager.ts';
import { explainPuzzle } from '../endgames/explain';
import ConfettiBurst from './ConfettiBurst';
import './EndgameTrainer.css';

/* -------------------------------------------------------------------------- */
/*                                    Types                                   */
/* -------------------------------------------------------------------------- */

export interface EndgamePuzzle {
  puzzle_id: string;
  /** FEN before the opponent's setup move. */
  fen: string;
  /** Space-separated UCI; the first token is the opponent's setup move. */
  moves: string;
  /** Lichess puzzle rating — the scale the curriculum tiers use. */
  rating?: number;
  /** Optional chess.com-scale rating emitted by the curriculum builder. */
  rating_chesscom?: number;
  themes?: string[];
  solution_moves?: number;
  game_url?: string;
  opening_tags?: string[];
}

export interface EndgameModule {
  module_id: string;
  name: string;
  concept?: string;
  /** Tier number from the curriculum file, when present. */
  tier?: number;
  puzzles: EndgamePuzzle[];
}

export type TrainingMode = 'learn' | 'drill';

export interface EndgameProgress {
  puzzleId: string | null;
  index: number;
  total: number;
  solved: number;
  attempts: number;
  hints: number;
  mode: TrainingMode;
}

export interface EndgameSummary {
  moduleId: string;
  solved: number;
  total: number;
  attempts: number;
  hints: number;
  elapsedSeconds: number;
  accuracy: number;
}

export interface EndgameTrainerProps {
  /** One module from the curriculum JSON. */
  module: EndgameModule;
  /** Banner label, e.g. "Tier 3 · Essential rook & minor pieces". */
  tierLabel?: string;
  /** 0-based puzzle to open first; clamped to the module. */
  initialIndex?: number;
  initialMode?: TrainingMode;
  /** Drill mode only: delay before auto-advancing after a solve. */
  autoAdvanceDelayMs?: number;
  onSolved?: (puzzle: EndgamePuzzle, index: number) => void;
  /** First wrong or illegal move, in `test` mode only; never fires twice. */
  onFail?: (puzzle: EndgamePuzzle, index: number) => void;
  onProgress?: (progress: EndgameProgress) => void;
  onComplete?: (summary: EndgameSummary) => void;
  /** Shown as "Back to roadmap" once the module is finished. */
  onExit?: () => void;
  /**
   * Test mode: hints, Retry, Next and the mode switch are removed, and the
   * first blunder ends the question instead of snapping back.
   */
  test?: boolean;
  className?: string;
}

type Tone = 'idle' | 'good' | 'bad';

interface Status {
  tone: Tone;
  text: string;
}

interface Timeline {
  /** Raw UCI sequence, setup move first. */
  moves: string[];
  /** `fens[i]` is the position before `moves[i]`; the last entry is final. */
  fens: string[];
  /** Side that has to solve the puzzle. */
  solver: 'w' | 'b';
}

type TimelineResult =
  | { ok: true; timeline: Timeline }
  | { ok: false; error: string };

/* -------------------------------------------------------------------------- */
/*                                  Constants                                 */
/* -------------------------------------------------------------------------- */

const UCI_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const SETUP_DELAY_MS = 200;
const REPLY_DELAY_MS = 200;
const FLASH_MS = 900;
const HINT_COLOUR = '#dfc08a';

/** Inset ring: the board paints last-move backgrounds over `background`. */
const HINT_STYLE: CSSProperties = {
  boxShadow: `inset 0 0 0 3px ${HINT_COLOUR}, inset 0 0 20px rgba(223, 192, 138, 0.45)`,
};

/* -------------------------------------------------------------------------- */
/*                                  Helpers                                   */
/* -------------------------------------------------------------------------- */

function toUci(move: Move): string {
  return `${move.from}${move.to}${move.promotion ?? ''}`;
}

/** Lichess always starts a puzzle with the opponent's move. */
function solverOf(fen: string): 'w' | 'b' {
  return fen.split(' ')[1] === 'w' ? 'b' : 'w';
}

function sideName(color: 'w' | 'b'): string {
  return color === 'w' ? 'White' : 'Black';
}

/** Replays the UCI sequence once so every intermediate position is available. */
function buildTimeline(puzzle: EndgamePuzzle): TimelineResult {
  const moves = puzzle.moves.trim().split(/\s+/).filter(Boolean);
  if (moves.length < 2) {
    return { ok: false, error: 'This puzzle has no solution moves.' };
  }

  let game: Chess;
  try {
    game = new Chess(puzzle.fen);
  } catch {
    return { ok: false, error: 'This puzzle has an invalid FEN.' };
  }

  const fens = [game.fen()];
  for (const uci of moves) {
    if (!UCI_RE.test(uci)) {
      return { ok: false, error: `Illegal puzzle notation “${uci}”.` };
    }
    try {
      game.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        ...(uci.length === 5 ? { promotion: uci[4] } : {}),
      });
    } catch {
      return { ok: false, error: `The move “${uci}” does not fit the position.` };
    }
    fens.push(game.fen());
  }

  return { ok: true, timeline: { moves, fens, solver: solverOf(puzzle.fen) } };
}

/** Everything `buildTimeline` reads, so memoising on it is safe. */
function puzzleKey(puzzle: EndgamePuzzle): string {
  return `${puzzle.puzzle_id}:${puzzle.fen}:${puzzle.moves}`;
}

function isMatePuzzle(themes: string[] | undefined): boolean {
  return Boolean(themes?.some((theme) => theme.startsWith('mate')));
}

function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/* -------------------------------------------------------------------------- */
/*                                 Component                                  */
/* -------------------------------------------------------------------------- */

export default function EndgameTrainer({
  module: studyModule,
  tierLabel,
  initialIndex = 0,
  initialMode = 'learn',
  autoAdvanceDelayMs = 1400,
  onSolved,
  onFail,
  onProgress,
  onComplete,
  onExit,
  test = false,
  className,
}: EndgameTrainerProps) {
  const puzzles = studyModule.puzzles;
  const total = puzzles.length;
  const clampedInitial = Math.min(Math.max(0, initialIndex), Math.max(0, total - 1));
  const boardRef = useRef<ChessBoardWrapperHandle>(null);
  const mounted = useRef(true);

  const [index, setIndex] = useState(clampedInitial);
  const [mode, setMode] = useState<TrainingMode>(initialMode);
  const [step, setStep] = useState(1);
  const [solvedIds, setSolvedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [attempts, setAttempts] = useState(0);
  const [misses, setMisses] = useState(0);
  const [hintOn, setHintOn] = useState(false);
  const [hintsUsed, setHintsUsed] = useState(0);
  const [ready, setReady] = useState(false);
  const [solved, setSolved] = useState(false);
  const [finished, setFinished] = useState(false);
  const [status, setStatus] = useState<Status>({
    tone: 'idle',
    text: 'Loading the position…',
  });
  const [flash, setFlash] = useState<Tone>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [runStartedAt, setRunStartedAt] = useState(() => Date.now());
  /** Bumped by "Restart module" to replay the first puzzle even if it is open. */
  const [runToken, setRunToken] = useState(0);

  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const puzzle = total > 0 ? puzzles[Math.min(index, Math.max(0, total - 1))] : null;
  const activeKey = puzzle ? puzzleKey(puzzle) : '';

  /* Callbacks live in refs: a parent re-render must not re-run an effect. */
  const onSolvedRef = useRef(onSolved);
  const onFailRef = useRef(onFail);
  const onProgressRef = useRef(onProgress);
  const onCompleteRef = useRef(onComplete);
  useEffect(() => {
    onSolvedRef.current = onSolved;
    onFailRef.current = onFail;
    onProgressRef.current = onProgress;
    onCompleteRef.current = onComplete;
  }, [onComplete, onFail, onProgress, onSolved]);

  /** One failure per position, however many stray clicks follow it. */
  const failNotified = useRef(false);

  /* Keyed on activeKey only: the puzzle's identity, not its object. */
  const timelineResult = useMemo<TimelineResult>(
    () =>
      puzzle ? buildTimeline(puzzle) : { ok: false, error: 'This module has no puzzles.' },
    // `activeKey` covers every field `buildTimeline` reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeKey],
  );
  const timeline = timelineResult.ok ? timelineResult.timeline : null;

  const solvedCount = solvedIds.size;
  const percentSolved = total > 0 ? Math.round((solvedCount / total) * 100) : 0;

  /*
   * `playMoves` fires `onMove` for the moves it plays, so a scripted setup or
   * reply would otherwise be judged as a student move. This flag brackets every
   * board-driven move; `handleMove` ignores anything the script plays.
   */
  const scripted = useRef(false);
  const playScripted = useCallback(async (uci: string, intervalMs: number) => {
    scripted.current = true;
    try {
      return await boardRef.current?.playMoves([uci], { intervalMs });
    } finally {
      scripted.current = false;
    }
  }, []);

  /* ------------------------------- Flash ---------------------------------- */

  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showFlash = useCallback((tone: Tone) => {
    setFlash(tone);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash('idle'), FLASH_MS);
  }, []);

  /* ---------------------------- Module changes ---------------------------- */

  useEffect(() => {
    mounted.current = true;
    setIndex(clampedInitial);
    setSolvedIds(new Set());
    setAttempts(0);
    setMisses(0);
    setHintsUsed(0);
    setHintOn(false);
    setFinished(false);
    setSolved(false);
    setElapsed(0);
    setRunStartedAt(Date.now());
    // Only a different module restarts the run; `clampedInitial` is its opening index.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studyModule.module_id]);

  /*
   * One entry point for "show this puzzle from the top": first load, Retry and
   * Restart module all call it, so the reset → setup move → unlock sequence
   * exists once. The token makes a superseded start inert if the student hits
   * Retry or Next while the setup move is still animating.
   */
  const setupTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startToken = useRef(0);

  const startPosition = useCallback(
    (line: Timeline) => {
      const token = ++startToken.current;
      if (setupTimer.current) clearTimeout(setupTimer.current);

      const board = boardRef.current;
      board?.cancelPlayback();
      board?.reset(line.fens[0]);

      setStep(1);
      setMisses(0);
      setHintOn(false);
      setSolved(false);
      setReady(false);
      failNotified.current = false;
      setStatus({ tone: 'idle', text: 'Watch the setup move…' });

      /* One frame so the reset paints before the setup move animates. */
      setupTimer.current = setTimeout(() => {
        void (async () => {
          const played = await playScripted(line.moves[0], SETUP_DELAY_MS);
          if (!mounted.current || token !== startToken.current) return;
          if (played === false) {
            setStatus({ tone: 'bad', text: 'The setup move could not be played.' });
            return;
          }
          setReady(true);
          setStatus({
            tone: 'idle',
            text: `${sideName(line.solver)} to move — find the best continuation.`,
          });
        })();
      }, 40);
    },
    [playScripted],
  );

  /* --------------------------- Puzzle activation -------------------------- */

  useEffect(() => {
    if (!timeline) {
      setReady(false);
      setStatus({ tone: 'idle', text: 'This module has no playable puzzles.' });
      return;
    }

    startPosition(timeline);

    return () => {
      startToken.current += 1;
      if (setupTimer.current) clearTimeout(setupTimer.current);
      boardRef.current?.cancelPlayback();
    };
  }, [activeKey, runToken, startPosition, timeline]);

  /* --------------------------------- Clock -------------------------------- */

  useEffect(() => {
    if (finished || total === 0) return;
    const timer = setInterval(() => {
      setElapsed(Math.floor((Date.now() - runStartedAt) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [finished, runStartedAt, total]);

  /* -------------------------------- Summary ------------------------------- */

  const summary = useMemo<EndgameSummary>(
    () => ({
      moduleId: studyModule.module_id,
      solved: solvedCount,
      total,
      attempts,
      hints: hintsUsed,
      elapsedSeconds: elapsed,
      accuracy: total > 0 ? Math.round((solvedCount / total) * 100) : 0,
    }),
    [attempts, elapsed, hintsUsed, solvedCount, studyModule.module_id, total],
  );
  const summaryRef = useRef(summary);
  summaryRef.current = summary;

  const finishModule = useCallback(() => {
    if (!mounted.current) return;
    boardRef.current?.cancelPlayback();
    playTone('achievement');
    setFinished(true);
    setReady(false);
    setStatus({ tone: 'good', text: 'Module complete.' });
    onCompleteRef.current?.(summaryRef.current);
  }, []);

  const goNext = useCallback(() => {
    if (total === 0) return;
    if (index + 1 >= total) {
      finishModule();
      return;
    }
    boardRef.current?.cancelPlayback();
    setHintOn(false);
    setIndex(index + 1);
  }, [finishModule, index, total]);

  /* Drill mode advances by itself; Learn mode waits for the student. */
  useEffect(() => {
    if (!solved || finished || mode !== 'drill') return;
    const timer = setTimeout(goNext, autoAdvanceDelayMs);
    return () => clearTimeout(timer);
  }, [autoAdvanceDelayMs, finished, goNext, mode, solved]);

  /* -------------------------------- Solving ------------------------------- */

  const markSolved = useCallback(() => {
    if (!puzzle || !mounted.current) return;
    playTone('correct');
    setSolved(true);
    setReady(false);
    setHintOn(false);
    setSolvedIds((previous) => {
      if (previous.has(puzzle.puzzle_id)) return previous;
      const next = new Set(previous);
      next.add(puzzle.puzzle_id);
      return next;
    });
    showFlash('good');
    setStatus({
      tone: 'good',
      text: test
        ? 'Correct.'
        : mode === 'drill'
          ? 'Solved — next position loading.'
          : 'Solved — next puzzle when you are ready.',
    });
    onSolvedRef.current?.(puzzle, index);
  }, [index, mode, puzzle, showFlash, test]);

  const registerMiss = useCallback(
    (message: string) => {
      if (!mounted.current) return;
      playTone('wrong');
      setAttempts((value) => value + 1);
      setMisses((value) => value + 1);
      setHintOn(false);
      showFlash('bad');
      setStatus({ tone: 'bad', text: message });
    },
    [showFlash],
  );

  const handleMove = useCallback(
    (move: Move) => {
      if (scripted.current || !timeline || !puzzle || !ready || solved) return;
      const expected = timeline.moves[step];
      if (!expected) return;

      if (toUci(move) !== expected) {
        /* In a test the first blunder is final: the position stays on screen
           so the review can show what was played. */
        if (test) {
          registerMiss('Not the move — this question is over.');
          setReady(false);
          if (!failNotified.current) {
            failNotified.current = true;
            onFailRef.current?.(puzzle, index);
          }
          return;
        }
        /* Legal but not the puzzle's move: restore the pre-move position. */
        registerMiss(
          mode === 'drill'
            ? 'Not the move — marked as a miss. Pieces snap back.'
            : 'Not the move — pieces snap back. Try again.',
        );
        boardRef.current?.cancelPlayback();
        boardRef.current?.reset(timeline.fens[step]);
        return;
      }

      const reply = step + 1;
      if (reply >= timeline.moves.length) {
        markSolved();
        return;
      }

      /* The defender answers automatically after a short, readable delay. */
      setReady(false);
      setStatus({ tone: 'idle', text: 'Opponent replies…' });
      void (async () => {
        const played = await playScripted(timeline.moves[reply], REPLY_DELAY_MS);
        if (played === false || !mounted.current) return;
        const nextStep = reply + 1;
        if (nextStep >= timeline.moves.length) {
          markSolved();
          return;
        }
        setStep(nextStep);
        setReady(true);
        setStatus({
          tone: 'idle',
          text: `${sideName(timeline.solver)} to move — find the best continuation.`,
        });
      })();
    },
    [index, markSolved, mode, playScripted, puzzle, ready, registerMiss, solved, step, test, timeline],
  );

  const handleIllegalMove = useCallback(() => {
    if (!ready || solved) return;
    if (test) {
      registerMiss('Illegal move — this question is over.');
      setReady(false);
      if (!failNotified.current && puzzle) {
        failNotified.current = true;
        onFailRef.current?.(puzzle, index);
      }
      return;
    }
    registerMiss('Illegal move — the piece snaps back.');
  }, [index, puzzle, ready, registerMiss, solved, test]);

  /* -------------------------------- Controls ------------------------------ */

  const canHint =
    !test && Boolean(timeline) && ready && !solved && (mode === 'learn' || misses > 0);

  const requestHint = useCallback(() => {
    if (!canHint) return;
    setHintOn(true);
    setHintsUsed((value) => value + 1);
    setStatus({
      tone: 'idle',
      text: 'Hint: the gold squares are the source and destination.',
    });
  }, [canHint]);

  const retry = useCallback(() => {
    if (timeline) startPosition(timeline);
  }, [startPosition, timeline]);

  const restartModule = useCallback(() => {
    setSolvedIds(new Set());
    setAttempts(0);
    setHintsUsed(0);
    setFinished(false);
    setElapsed(0);
    setRunStartedAt(Date.now());
    setIndex(0);
    setRunToken((value) => value + 1);
  }, []);

  const changeMode = useCallback((next: TrainingMode) => {
    setMode(next);
    if (next === 'drill') setHintOn(false);
  }, []);

  /* -------------------------------- Reporting ----------------------------- */

  useEffect(() => {
    onProgressRef.current?.({
      puzzleId: puzzle?.puzzle_id ?? null,
      index,
      total,
      solved: solvedCount,
      attempts,
      hints: hintsUsed,
      mode,
    });
  }, [activeKey, attempts, hintsUsed, index, mode, solvedCount, total]);

  /* --------------------------------- Hint UI ------------------------------ */

  const hint = useMemo(() => {
    if (!hintOn || !timeline) return null;
    const uci = timeline.moves[step];
    if (!uci) return null;
    return { from: uci.slice(0, 2), to: uci.slice(2, 4) };
  }, [hintOn, step, timeline]);

  const highlights = useMemo<Record<string, CSSProperties> | undefined>(() => {
    if (!hint) return undefined;
    return { [hint.from]: HINT_STYLE, [hint.to]: HINT_STYLE };
  }, [hint]);

  const arrows = useMemo(
    () => (hint ? [{ startSquare: hint.from, endSquare: hint.to, color: HINT_COLOUR }] : []),
    [hint],
  );

  useEffect(
    () => () => {
      if (flashTimer.current) clearTimeout(flashTimer.current);
      if (setupTimer.current) clearTimeout(setupTimer.current);
    },
    [],
  );

  /* --------------------------------- Render ------------------------------- */

  if (!puzzle || total === 0) {
    return (
      <section className={`et ${className ?? ''}`} aria-label="Endgame trainer">
        <p className="et-empty">
          {timelineResult.ok ? 'This module has no puzzles yet.' : timelineResult.error}
        </p>
      </section>
    );
  }

  const explanation = explainPuzzle(puzzle, studyModule.concept);
  const solver = timeline?.solver ?? solverOf(puzzle.fen);
  const goal = isMatePuzzle(puzzle.themes)
    ? `${sideName(solver)} to play and mate`
    : `${sideName(solver)} to play and win`;
  const ratingLabel =
    puzzle.rating_chesscom !== undefined && puzzle.rating !== undefined
      ? `${puzzle.rating_chesscom} chess.com · ${puzzle.rating} Lichess`
      : puzzle.rating_chesscom !== undefined
        ? `${puzzle.rating_chesscom} chess.com`
        : puzzle.rating !== undefined
          ? `${puzzle.rating} Lichess`
          : 'Unrated';

  const statusIcon = status.tone === 'good' ? '✓' : status.tone === 'bad' ? '✕' : '●';

  return (
    <section
      className={`et ${className ?? ''}`}
      aria-labelledby={`et-title-${studyModule.module_id}`}
    >
      {/* ----------------------------- Goal banner ---------------------------- */}
      <header className={`et-banner et-banner--${status.tone}`}>
        <div className="et-banner__copy">
          <p className="et-eyebrow">
            {tierLabel ?? (studyModule.tier ? `Tier ${studyModule.tier}` : 'Endgame curriculum')}
          </p>
          <h2 className="et-banner__title" id={`et-title-${studyModule.module_id}`}>
            {goal}
          </h2>
          <p className="et-banner__sub">{studyModule.name}</p>
        </div>

        <div className="et-banner__progress">
          <span className="et-banner__count">
            Puzzle <strong>{index + 1}</strong> of {total}
          </span>
          <span
            className="et-banner__bar"
            role="progressbar"
            aria-valuemin={1}
            aria-valuemax={total}
            aria-valuenow={index + 1}
            aria-label="Puzzle progress"
          >
            <span style={{ width: `${((index + 1) / total) * 100}%` }} />
          </span>
          <span className="et-banner__meta">
            {solvedCount} solved · {percentSolved}% · {attempts} attempt
            {attempts === 1 ? '' : 's'}
          </span>
        </div>
      </header>

      <div className="et-layout">
        {/* ------------------------------ Board zone --------------------------- */}
        <div
          className={`et-board${flash === 'bad' ? ' is-bad' : ''}${
            flash === 'good' ? ' is-good' : ''
          }`}
        >
          <ChessBoardWrapper
            ref={boardRef}
            fen={timeline?.fens[0] ?? puzzle.fen}
            orientation={solver === 'w' ? 'white' : 'black'}
            interactive={ready && !solved}
            arrows={arrows}
            highlights={highlights}
            highlightLastMove
            onMove={handleMove}
            onIllegalMove={handleIllegalMove}
          />
          <span className="et-board__flash" aria-hidden="true" />
        </div>

        {/* -------------------------- Trainer control hub ---------------------- */}
        <aside className="et-hub" aria-label="Trainer controls">
          <div className="et-hub__head">
            <p className="et-eyebrow">Now training</p>
            <h3 className="et-hub__title">{studyModule.name}</h3>
            <p className="et-hub__meta">
              <span className="et-rating" title="Puzzle rating">
                {ratingLabel}
              </span>
              {puzzle.opening_tags?.[0] ? (
                <span className="et-tag">{puzzle.opening_tags[0].replace(/_/g, ' ')}</span>
              ) : null}
            </p>
          </div>

          {test ? null : (
            <>
              <div className="et-modes" role="group" aria-label="Training mode">
                <button
                  type="button"
                  className={`et-mode${mode === 'learn' ? ' is-active' : ''}`}
                  aria-pressed={mode === 'learn'}
                  onClick={() => changeMode('learn')}
                >
                  Guided
                </button>
                <button
                  type="button"
                  className={`et-mode${mode === 'drill' ? ' is-active' : ''}`}
                  aria-pressed={mode === 'drill'}
                  onClick={() => changeMode('drill')}
                >
                  Drill
                </button>
                {/* The clock is a drill instrument; in Guided it would only
                    add pressure to a lesson. */}
                {mode === 'drill' ? (
                  <span className="et-modes__clock" aria-label="Elapsed time">
                    {formatClock(elapsed)}
                  </span>
                ) : null}
              </div>
              <p className="et-mode-note">
                {mode === 'learn'
                  ? 'Guided: hints on tap, the idea explained, and you decide when to move on.'
                  : 'Drill: no hint until you miss, and a solved position advances on its own.'}
              </p>
            </>
          )}

          <p className={`et-status et-status--${status.tone}`} role="status" aria-live="polite">
            <span className="et-status__icon" aria-hidden="true">
              {statusIcon}
            </span>
            {status.text}
          </p>

          {studyModule.concept && mode === 'learn' && !test ? (
            <p className="et-concept">
              <strong>Idea.</strong> {studyModule.concept}
            </p>
          ) : null}

          {/* What this particular puzzle is about, and — once it is solved or
              revealed — the line that does it. Drill mode withholds the idea
              until then; Guided shows it from the start. */}
          {!test ? (
            <div className="et-explain">
              <p className="et-explain__topic">{explanation.topic}</p>
              {mode === 'learn' || solved ? (
                <p className="et-explain__idea">{explanation.idea}</p>
              ) : (
                <p className="et-explain__idea et-explain__idea--held">
                  The idea is shown once the position is solved, or pick Guided to
                  read it now.
                </p>
              )}
              {solved && explanation.line ? (
                <p className="et-explain__line">
                  <span>Solution</span> {explanation.line}
                </p>
              ) : null}
            </div>
          ) : null}

          <dl className="et-stats">
            <div>
              <dt>Solved</dt>
              <dd>
                {solvedCount}
                <span>/{total}</span>
              </dd>
            </div>
            <div>
              <dt>Attempts</dt>
              <dd>{attempts}</dd>
            </div>
            <div>
              <dt>Hints</dt>
              <dd>{hintsUsed}</dd>
            </div>
          </dl>

          {test ? (
            <p className="et-note">Test conditions: no hints, no retries. One wrong move ends the question.</p>
          ) : finished ? (
            <div className="et-complete">
              <ConfettiBurst />
              <p className="et-complete__title">Module complete</p>
              <p className="et-complete__copy">
                {solvedCount} of {total} solved ({summary.accuracy}%) in{' '}
                {formatClock(elapsed)}.
              </p>
              <div className="et-complete__actions">
                {onExit ? (
                  <button type="button" className="button" onClick={onExit}>
                    Back to roadmap
                  </button>
                ) : null}
                <button type="button" className="button button--ghost" onClick={restartModule}>
                  Restart module
                </button>
              </div>
            </div>
          ) : (
            <div className="et-actions">
              <button
                type="button"
                className="et-action et-action--hint"
                onClick={requestHint}
                disabled={!canHint || hintOn}
                title={
                  mode === 'drill' && misses === 0
                    ? 'Hints unlock after a miss in Drill mode'
                    : 'Highlight the source and destination squares'
                }
              >
                Hint
              </button>
              <button type="button" className="et-action" onClick={retry} disabled={!timeline}>
                Retry
              </button>
              <button type="button" className="et-action et-action--next" onClick={goNext}>
                {index + 1 >= total ? 'Finish module' : 'Next puzzle'}
                <span aria-hidden="true">→</span>
              </button>
            </div>
          )}

          <p className="et-note">
            {mode === 'learn'
              ? 'Learn mode: hints are always available and the board waits for you after a solve.'
              : 'Drill mode: hints unlock after a miss, and solved positions advance automatically.'}
          </p>
        </aside>
      </div>
    </section>
  );
}
