import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Move } from 'chess.js';
import type { BoardArrow } from './ChessBoardWrapper';
import { BoardSlot, useBoardHandle } from '../board/PersistentBoard';
import type { QuizSegment } from '../courses/courseService';
import type { OpeningTag } from '../courses/openingTag';
import { playSound } from '../services/soundService';
import './LineQuiz.css';

/** Auto-played opponent moves: quick, so the drill keeps its rhythm. */
const OPPONENT_DELAY_MS = 260;
/** Hint the piece after this many wrong tries; solve it for them after five. */
const HINT_AFTER = 3;
const REVEAL_AFTER = 5;
/** How long the green / red square stays lit after a move. */
const CORRECT_FLASH_MS = 300;
const WRONG_FLASH_MS = 480;
const SHAKE_MS = 340;

export interface QuizResult {
  asked: number;
  clean: number;
  percent: number;
}

export interface LineQuizProps {
  /** Trunk first, then every written side line. */
  segments: QuizSegment[];
  /** The side being tested; the other side plays itself. */
  color: 'w' | 'b';
  title: string;
  /** Shown above the board, e.g. the chapter the quiz belongs to. */
  subtitle?: string;
  /** ECO code and name of the line, from the chapter. */
  opening?: OpeningTag | null;
  /** Coach notes per segment, aligned with its moves (`chapterQuizNotes`). */
  notes?: Record<string, string[]>;
  onFinish: (result: QuizResult) => void;
  onExit: () => void;
  /**
   * When given, the line-complete card offers the next drill; the host decides
   * what "next" means (the next due line).
   */
  onNextChapter?: () => void;
  /** Where the hand-off goes, shown on the complete card. */
  nextLabel?: string;
}

function uciOf(move: Move): string {
  return `${move.from}${move.to}${move.promotion ?? ''}`;
}

/** A segment with no moves for the tested side cannot be quizzed. */
function playableSegments(segments: QuizSegment[], color: 'w' | 'b'): QuizSegment[] {
  return segments.filter((segment) => segment.moves.some((move) => move.color === color));
}

/** Move number and side the segment starts from, read out of its FEN. */
function fenStart(fen: string): { number: number; color: 'w' | 'b' } {
  const parts = fen.split(' ');
  return { color: parts[1] === 'b' ? 'b' : 'w', number: Number(parts[5]) || 1 };
}

/**
 * Line quiz: the opponent's moves play themselves, the player answers.
 *
 * The board is the work surface and the panel is the coach: whose turn it is,
 * the history so far, why the last move was played, and the three actions that
 * matter (Hint, Retry, Next line). Every correct move is one point; a move
 * answered after mistakes, hints or a reveal is not clean.
 */
function LineQuizComponent({
  segments,
  color,
  title,
  subtitle,
  opening,
  notes,
  onFinish,
  onExit,
  onNextChapter,
  nextLabel,
}: LineQuizProps) {
  const other = color === 'w' ? 'b' : 'w';
  const own = useMemo(() => playableSegments(segments, color), [segments, color]);
  const opposite = useMemo(() => playableSegments(segments, other), [segments, other]);
  /* A study is usually written for one side, and the course's colour toggle can
     point at the other one. Asking the side that actually has moves beats a
     quiz that can never ask anything. */
  const switched = own.length === 0 && opposite.length > 0;
  const usable = switched ? opposite : own;
  const tested = switched ? other : color;

  const boardRef = useBoardHandle();
  const autoPlaying = useRef(false);
  const turnFen = useRef<string | null>(null);
  const mistakeRef = useRef(0);
  const finished = useRef(false);
  const flashTimer = useRef(0);
  const shakeTimer = useRef(0);

  const [segmentIndex, setSegmentIndex] = useState(0);
  const [moveIndex, setMoveIndex] = useState(0);
  const [orientation, setOrientation] = useState<'white' | 'black'>(
    tested === 'w' ? 'white' : 'black',
  );
  const [phase, setPhase] = useState<'run' | 'done'>('run');
  const [message, setMessage] = useState('Watch the reply, then play your move.');
  const [asked, setAsked] = useState(0);
  const [clean, setClean] = useState(0);
  const [hint, setHint] = useState<BoardArrow | null>(null);
  const [hintStage, setHintStage] = useState(0);
  const [flash, setFlash] = useState<{ square: string; tone: 'good' | 'bad' } | null>(null);
  const [shaking, setShaking] = useState(false);
  const [result, setResult] = useState<QuizResult | null>(null);

  const segment = usable[segmentIndex];
  const expected = segment?.moves[moveIndex];
  const turn: 'you' | 'opponent' | 'done' =
    phase === 'done' ? 'done' : expected && expected.color === tested ? 'you' : 'opponent';

  const totalAsked = useMemo(
    () =>
      usable.reduce(
        (sum, entry) => sum + entry.moves.filter((move) => move.color === tested).length,
        0,
      ),
    [usable, tested],
  );

  const accuracy = asked === 0 ? 0 : Math.round((clean / asked) * 100);

  /* The history the player has earned: solved moves, the current question, and
     dots for what is still ahead. Nothing from the future leaks the line. */
  const pgn = useMemo(() => {
    if (!segment) return [];
    let number = fenStart(segment.startFen).number;
    return segment.moves.map((move, index) => {
      const num = move.color === 'w' ? `${number}.` : '';
      if (move.color === 'b') number += 1;
      const current = index === moveIndex;
      return {
        key: `${move.uci}-${index}`,
        num,
        san: index < moveIndex ? move.san : current && move.color === tested ? '?' : '·',
        state: index < moveIndex ? 'past' : current ? 'now' : 'future',
      };
    });
  }, [moveIndex, segment, tested]);

  /* The note behind the last move played, which is safe to show: the answer for
     the current one is still hidden. */
  const lastNote = useMemo(() => {
    if (!segment || moveIndex === 0) return '';
    return notes?.[segment.id]?.[moveIndex - 1]?.trim() ?? '';
  }, [moveIndex, notes, segment]);

  /* The side being tested decides the default view; the flip button only
     overrides it for this line. */
  useEffect(() => {
    setOrientation(tested === 'w' ? 'white' : 'black');
  }, [tested]);

  /* Fresh position whenever a new line starts. */
  useEffect(() => {
    if (phase !== 'run' || !segment) return;
    boardRef.current?.cancelPlayback();
    boardRef.current?.reset(segment.startFen);
    setHint(null);
    setHintStage(0);
    mistakeRef.current = 0;
  }, [boardRef, phase, segment]);

  /* The engine of the quiz: advance or wait, one ply at a time. */
  useEffect(() => {
    if (phase !== 'run') return;
    if (!usable[segmentIndex]) return;
    if (!expected) {
      /* End of this line — start the next one, or close the quiz. */
      if (segmentIndex + 1 < usable.length) {
        setSegmentIndex((index) => index + 1);
        setMoveIndex(0);
        setMessage('Next line.');
      } else if (!finished.current) {
        finished.current = true;
        const percent = asked === 0 ? 0 : Math.round((clean / asked) * 100);
        const summary = { asked, clean, percent };
        setResult(summary);
        setPhase('done');
        onFinish(summary);
      }
      return;
    }

    if (expected.color === tested) {
      turnFen.current = boardRef.current?.getFen() ?? null;
      setMessage('Your move.');
      return;
    }

    autoPlaying.current = true;
    const timer = setTimeout(() => {
      void boardRef.current?.playMoves([expected.uci], { intervalMs: 110 }).finally(() => {
        autoPlaying.current = false;
        setMoveIndex((index) => index + 1);
      });
    }, OPPONENT_DELAY_MS);
    return () => {
      clearTimeout(timer);
      autoPlaying.current = false;
    };
  }, [asked, clean, expected, onFinish, phase, segmentIndex, tested, usable]);

  useEffect(
    () => () => {
      window.clearTimeout(flashTimer.current);
      window.clearTimeout(shakeTimer.current);
    },
    [],
  );

  const highlight = useCallback((square: string, tone: 'good' | 'bad') => {
    setFlash({ square, tone });
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(
      () => setFlash(null),
      tone === 'good' ? CORRECT_FLASH_MS : WRONG_FLASH_MS,
    );
  }, []);

  const handleMove = useCallback(
    (move: Move) => {
      if (autoPlaying.current || phase !== 'run' || !expected) return;
      /* A move on the board while the state still says "opponent" is a race
         with the auto-play, not an answer: never mark it wrong. */
      if (expected.color !== tested) return;

      if (uciOf(move) === expected.uci) {
        setAsked((value) => value + 1);
        if (mistakeRef.current === 0) setClean((value) => value + 1);
        mistakeRef.current = 0;
        setHint(null);
        setHintStage(0);
        setMessage('Correct.');
        playSound(move.captured ? 'capture' : 'move');
        highlight(move.to, 'good');
        setMoveIndex((index) => index + 1);
        return;
      }

      /* Wrong move: red flash, a short shake, and the piece goes back. */
      playSound('illegal');
      highlight(move.to, 'bad');
      setShaking(true);
      window.clearTimeout(shakeTimer.current);
      shakeTimer.current = window.setTimeout(() => setShaking(false), SHAKE_MS);
      mistakeRef.current += 1;
      if (turnFen.current) boardRef.current?.reset(turnFen.current);
      setHintStage(0);

      if (mistakeRef.current >= REVEAL_AFTER) {
        setMessage(`That move was ${expected.san} — playing it for you.`);
        autoPlaying.current = true;
        setAsked((value) => value + 1);
        setTimeout(() => {
          void boardRef.current?.playMoves([expected.uci], { intervalMs: 120 }).finally(() => {
            autoPlaying.current = false;
            mistakeRef.current = 0;
            setHint(null);
            setMoveIndex((index) => index + 1);
          });
        }, 520);
        return;
      }

      if (mistakeRef.current >= HINT_AFTER) {
        setHint({
          startSquare: expected.uci.slice(0, 2),
          endSquare: expected.uci.slice(2, 4),
          color: '#d8b87d',
        });
        setMessage("Not that one. The arrow shows the move — play it.");
        return;
      }

      setMessage('Not that move. Look for the piece your line moves here.');
    },
    [expected, highlight, phase, tested],
  );

  const giveHint = useCallback(() => {
    if (phase !== 'run' || !expected || expected.color !== tested) return;
    setHintStage((stage) => {
      if (stage === 0) {
        setMessage('This is the piece — now find where it goes.');
        return 1;
      }
      setHint({
        startSquare: expected.uci.slice(0, 2),
        endSquare: expected.uci.slice(2, 4),
        color: '#d8b87d',
      });
      setMessage(`Play it to ${expected.uci.slice(2, 4)}.`);
      return 2;
    });
  }, [expected, phase, tested]);

  const resetLine = useCallback(() => {
    if (!segment) return;
    mistakeRef.current = 0;
    setHint(null);
    setHintStage(0);
    setMoveIndex(0);
    boardRef.current?.cancelPlayback();
    boardRef.current?.reset(segment.startFen);
    setMessage('Line reset. Play it from the top.');
  }, [boardRef, segment]);

  const restart = () => {
    finished.current = false;
    setSegmentIndex(0);
    setMoveIndex(0);
    setAsked(0);
    setClean(0);
    setResult(null);
    setPhase('run');
    setMessage('Watch the reply, then play your move.');
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (event.key === 'h' || event.key === 'H') {
        event.preventDefault();
        giveHint();
      } else if (event.key === 'r' || event.key === 'R') {
        event.preventDefault();
        resetLine();
      } else if (event.code === 'Space') {
        event.preventDefault();
        if (phase === 'done' && onNextChapter) onNextChapter();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [giveHint, onNextChapter, phase, resetLine]);

  /* Inset shadows rather than backgrounds: the board paints its last-move tint
     over any background on the same square, which would hide the feedback. */
  const highlights = useMemo(() => {
    const map: Record<string, { boxShadow: string }> = {};
    if (hintStage >= 1 && expected?.color === tested) {
      map[expected.uci.slice(0, 2)] = { boxShadow: 'inset 0 0 0 999px rgba(216, 184, 125, 0.42)' };
    }
    if (flash) {
      map[flash.square] = {
        boxShadow:
          flash.tone === 'good'
            ? 'inset 0 0 0 999px rgba(96, 170, 112, 0.45)'
            : 'inset 0 0 0 999px rgba(198, 84, 84, 0.45)',
      };
    }
    return Object.keys(map).length > 0 ? map : undefined;
  }, [expected, flash, hintStage, tested]);

  const progress = totalAsked === 0 ? 0 : Math.round((asked / totalAsked) * 100);

  return (
    <section className="quiz" aria-label={`${title} drill`}>
      <header className="quiz__top">
        <button type="button" className="quiz__back" onClick={onExit} aria-label="Back to drill">
          ←
        </button>
        <div className="quiz__titles">
          <p className="quiz__eyebrow">{subtitle ?? 'Drill'}</p>
          <h1>{title}</h1>
          <p className="quiz__opening">
            {opening && <span className="quiz__eco">{opening.eco}</span>}
            {opening?.name || 'Opening drill'}
          </p>
        </div>
        <div className="quiz__meter">
          <span>
            Line {segmentIndex + 1}/{usable.length}
          </span>
          <span>
            {asked}/{totalAsked} moves
          </span>
          <span>{accuracy}% clean</span>
        </div>
        <button
          type="button"
          className="quiz__flip"
          onClick={() => setOrientation((side) => (side === 'white' ? 'black' : 'white'))}
          title="Flip board"
          aria-label="Flip board"
        >
          ⇅
        </button>
      </header>

      <div className="quiz__bar" aria-hidden="true">
        <span style={{ width: `${progress}%` }} />
      </div>

      {usable.length === 0 ? (
        <div className="quiz__done">
          <p className="quiz__eyebrow">Nothing to drill</p>
          <p className="quiz__summary">
            This chapter has no moves in the PGN, so there is nothing to ask. Read the
            position, or import a study with played moves to drill.
          </p>
          <div className="quiz__done-actions">
            <button type="button" className="secondary-btn" onClick={onExit}>
              Back to drill
            </button>
          </div>
        </div>
      ) : (
        <div className="quiz__body">
          <div className={`quiz__board${shaking ? ' is-shaking' : ''}`}>
            <BoardSlot
              props={{
                orientation,
                /* Input only on the player's turn: the opponent's move is the
                   board's job, and clicking through it must not count. */
                interactive: phase === 'run' && expected?.color === tested,
                onMove: handleMove,
                arrows: hint ? [hint] : undefined,
                highlights,
              }}
            />
          </div>

          <aside className="quiz__panel" aria-live="polite">
            {phase === 'done' && result ? (
              <div className="quiz__complete">
                <p className="quiz__eyebrow">Line complete</p>
                <p className="quiz__score">{result.percent}%</p>
                <p className="quiz__summary">
                  {result.clean} of {result.asked} moves played cleanly
                  {result.percent >= 90 ? ' — this line is yours.' : ' — run it again while it is fresh.'}
                </p>
                <div className="quiz__takeaway">
                  <h3>Takeaway</h3>
                  <p>
                    {lastNote ||
                      'The line ends here. Replay it until the moves come without naming them.'}
                  </p>
                </div>
                <div className="quiz__done-actions">
                  {onNextChapter && (
                    <button type="button" className="primary-btn" onClick={onNextChapter}>
                      Next line{nextLabel ? ` · ${nextLabel}` : ''}
                    </button>
                  )}
                  <button type="button" className="secondary-btn" onClick={restart}>
                    Drill it again
                  </button>
                  <button type="button" className="secondary-btn" onClick={onExit}>
                    Back to drill
                  </button>
                </div>
                {onNextChapter && (
                  <p className="quiz__keys">
                    <kbd>Space</kbd> next line
                  </p>
                )}
              </div>
            ) : (
              <>
                <div className="quiz__turn" data-turn={turn}>
                  <span className="quiz__turn-dot" aria-hidden="true" />
                  {turn === 'you'
                    ? `Your move — ${tested === 'w' ? 'White' : 'Black'}`
                    : 'Opponent replies'}
                </div>

                <p className="quiz__message">{message}</p>

                <div className="quiz__pgn" aria-label="Moves so far">
                  {pgn.map((move) => (
                    <span key={move.key} className="quiz__pgn-move" data-state={move.state}>
                      {move.num && <em>{move.num}</em>}
                      {move.san}
                    </span>
                  ))}
                </div>

                <div className="quiz__why">
                  <h3>Why this move?</h3>
                  <p>
                    {lastNote ||
                      'Play from memory — the note appears here once the move is on the board.'}
                  </p>
                </div>

                <dl className="quiz__stats">
                  <div>
                    <dt>Move</dt>
                    <dd>
                      {Math.min(asked + 1, totalAsked)} / {totalAsked}
                    </dd>
                  </div>
                  <div>
                    <dt>Clean</dt>
                    <dd>{clean}</dd>
                  </div>
                  <div>
                    <dt>Accuracy</dt>
                    <dd>{accuracy}%</dd>
                  </div>
                </dl>

                <div className="quiz__actions">
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={giveHint}
                    disabled={phase !== 'run' || turn !== 'you'}
                  >
                    {hintStage === 0 ? 'Hint' : hintStage === 1 ? 'Show target' : 'Hinted'}
                  </button>
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={resetLine}
                    disabled={phase !== 'run'}
                  >
                    Retry
                  </button>
                </div>

                <p className="quiz__keys">
                  <kbd>H</kbd> hint · <kbd>R</kbd> retry
                </p>

                {switched && (
                  <p className="quiz__hint quiz__hint--warn">
                    This chapter has no {color === 'w' ? 'White' : 'Black'} moves, so the drill
                    asks for {tested === 'w' ? 'White' : 'Black'}.
                  </p>
                )}
              </>
            )}
          </aside>
        </div>
      )}
    </section>
  );
}

export default memo(LineQuizComponent);
