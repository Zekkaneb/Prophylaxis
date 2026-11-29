import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import type { Move } from 'chess.js';
import {
  START_FEN,
  type BoardArrow,
  type BoardOrientation,
  type BoardMove,
} from './ChessBoardWrapper';
import { BoardSlot, useBoardHandle } from '../board/PersistentBoard';
import { playSound } from '../services/soundService';
import { playTone } from '../play/audio/soundManager.ts';
import { nagToSymbol } from '../pgn/index.ts';
import {
  chapterLearned,
  chapterLineStats,
  chapterQuizSegments,
  readStudyProgress,
  recordDrill,
  writeLastChapter,
  writeStudyProgress,
} from '../courses/courseService';
import { db, type LineProgress } from '../db';
import { useAppearance } from '../theme/ThemeProvider';
import type { CourseChapter, CoursePly, PgnCourseRecord } from '../courses/types';
import './StudyView.css';

/**
 * Course player — one shell, two passes.
 *
 *   learn  — the main line plays itself move by move, pausing on every written
 *            note. Side lines are not mixed in: each one is a sub-chapter of
 *            its chapter on the course page. The side the course is written for
 *            is yours: those moves are played on the board, the other side
 *            answers by itself.
 *   review — the same rail, board and panel with the answers hidden: the other
 *            side plays, you reproduce your moves, and a finished chapter hands
 *            straight over to the next one.
 *
 * Both passes share the three-column stage, so moving between reading and
 * testing changes what the screen does, never where everything is.
 */

const STEP_SIZE = 3;
/* The rail shows the active chapter's neighbourhood first. A 40-chapter study
   should not turn the navigation into an endless wall on entry. */
const CHAPTER_WINDOW = 6;
/** A pause after an auto-played move, so the eye can follow it. Notes do not
    extend it: the line keeps its pace and the note reads in the panel. */
const AUTO_DELAY_MS = 640;
/** The opponent's move in review waits a little less: it is not a lesson. */
const REVIEW_DELAY_MS = 420;
/** How long the passed-chapter strip stays up before the hand-off. */
const ADVANCE_DELAY_MS = 1150;
/** Hint the piece after this many wrong tries; play it for them after five. */
const HINT_AFTER = 3;
const REVEAL_AFTER = 5;

/* A move answered wrong in a drill is not done with: it comes back once the run
   is over, three correct repetitions each, so the right move is what gets
   practised. */
const FIX_REPS = 3;

/* Confetti colours: the coach's gold leads, with muted board-side tones so the
   burst reads as celebration rather than alarm. */
const CONFETTI_COLORS = [
  '#e8ca8a',
  '#f2e7cf',
  '#9fb6d8',
  '#8fbf7f',
  '#d79a9a',
  '#c9b7e6',
  '#d9b25f',
];
/* A few pieces are chess pieces, so the burst belongs to this board. */
const CONFETTI_GLYPHS = ['♞', '♝', '♜', '♟'];

/** One missed move, waiting for its repetitions after the drill. */
interface QuizFix {
  /** Position the move is played from. */
  fen: string;
  uci: string;
  san: string;
}

export type StudyMode = 'learn' | 'quiz';

function annotate(ply: CoursePly | undefined): string {
  if (!ply) return '';
  return ply.nags.map((nag) => nagToSymbol(nag)).join('');
}

/**
 * A coach note, revealed a word at a time the way a model streams its answer:
 * a new explanation reads as being written rather than pasted in. Reduced
 * motion gets the whole note at once.
 */
function StreamText({ text }: { text: string }) {
  const words = useMemo(() => text.match(/\S+\s*/g) ?? [], [text]);
  const [count, setCount] = useState(() => {
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? words.length : 0;
    } catch {
      return words.length;
    }
  });

  useEffect(() => {
    let reduced = false;
    try {
      reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      reduced = false;
    }
    if (reduced || words.length === 0) {
      setCount(words.length);
      return;
    }
    setCount(0);
    let shown = 0;
    const timer = window.setInterval(() => {
      shown += 1;
      setCount(shown);
      if (shown >= words.length) window.clearInterval(timer);
    }, 32);
    return () => window.clearInterval(timer);
  }, [words]);

  const streaming = count < words.length;
  return (
    <>
      {words.slice(0, count).join('')}
      {streaming && <span className="study__note-caret" aria-hidden="true" />}
    </>
  );
}

function uciOf(move: Move): string {
  return `${move.from}${move.to}${move.promotion ?? ''}`;
}

function arrowFor(uci: string | undefined, color: string): BoardArrow | null {
  if (!uci) return null;
  return { startSquare: uci.slice(0, 2), endSquare: uci.slice(2, 4), color };
}

/** Rebuilds a re-importable PGN for the current chapter. */
function chapterToPgn(chapter: CourseChapter): string {
  const headers = { ...chapter.headers };
  if (chapter.starting_fen) {
    headers.SetUp = '1';
    headers.FEN = chapter.starting_fen;
  }
  const tagLines = Object.entries(headers).map(
    ([name, value]) => `[${name} "${String(value).replace(/"/g, "'")}"]`,
  );
  const parts: string[] = [];
  for (const ply of chapter.plies) {
    if (ply.color === 'w') parts.push(`${ply.move_number}.`);
    parts.push(ply.comment ? `${ply.san} {${ply.comment}}` : ply.san);
  }
  parts.push(chapter.result || '*');
  return `${tagLines.join('\n')}\n\n${parts.join(' ')}\n`;
}

function bookmarkKey(courseId: string, chapterId: string): string {
  return `chess-trainer.study-bookmarks.${courseId}.${chapterId}`;
}

function sideName(color: 'w' | 'b'): string {
  return color === 'w' ? 'White' : 'Black';
}

/**
 * A written side line studied as its own sub-chapter.
 *
 * The course page lists every alternative under its chapter, and opening one
 * should give a whole line, not a fragment: the chapter's main line from move
 * one, then the break where the book diverges. This builds exactly that — the
 * main line up to the move being replaced, that move dropped, and the
 * alternative with its own continuation.
 */
interface StudySubChapter {
  /** Synthetic id: reading progress, bookmarks and drills belong to this line. */
  id: string;
  label: string;
  plies: CoursePly[];
}

function buildSubChapter(
  chapter: CourseChapter | undefined,
  pick: { ply: number; alt: number } | null,
): StudySubChapter | null {
  if (!chapter || !pick) return null;
  const replaced = chapter.plies[pick.ply];
  const alternative = replaced?.alternatives?.[pick.alt];
  if (!replaced || !alternative || alternative.plies.length === 0) return null;

  /* The move right before the break no longer offers its branches: the chosen
     one is the line now, and the reminder must not hold the reader there. */
  const prefix = chapter.plies
    .slice(0, pick.ply)
    .map((ply, index) => (index === pick.ply - 1 ? { ...ply, alternatives: [] } : ply));

  return {
    id: `${chapter.chapter_id}::side::${pick.ply}::${pick.alt}`,
    label: `${replaced.move_number}${replaced.color === 'w' ? '.' : '…'} ${
      alternative.san
    } instead of ${replaced.san}`,
    plies: [...prefix, ...alternative.plies],
  };
}

/** One entry of a chapter's side-line dropdown. */
interface SideEntry {
  /** Same synthetic id the sub-chapter's progress row uses. */
  id: string;
  label: string;
  moves: number;
  /** Plies in the whole sub-chapter: main line to the break, then the branch. */
  total: number;
  plyIndex: number;
  altIndex: number;
}

function chapterSideLines(chapter: CourseChapter): SideEntry[] {
  const list: SideEntry[] = [];
  chapter.plies.forEach((ply, plyIndex) => {
    (ply.alternatives ?? []).forEach((alt, altIndex) => {
      if (alt.plies.length === 0) return;
      list.push({
        id: `${chapter.chapter_id}::side::${plyIndex}::${altIndex}`,
        label: `${ply.move_number}${ply.color === 'w' ? '.' : '…'} ${alt.san} instead of ${ply.san}`,
        moves: Math.ceil(alt.plies.length / 2),
        total: plyIndex + alt.plies.length,
        plyIndex,
        altIndex,
      });
    });
  });
  return list;
}

export interface StudyViewProps {
  course: PgnCourseRecord;
  /** Open straight into reading or straight into the review pass. */
  initialMode?: StudyMode;
  /** Chapter to open on: the library resumes where the course was left. */
  initialChapterIndex?: number;
  /** A side line to open on entry, as listed under its chapter on the course page. */
  initialSideLine?: { ply: number; alt: number } | null;
  onExit: () => void;
  onNotify: (message: string, tone?: 'success' | 'error') => void;
  onOpenSettings: () => void;
  onOpenReview: () => void;
}

function StudyView({
  course,
  initialMode = 'learn',
  initialChapterIndex = 0,
  initialSideLine = null,
  onExit,
  onNotify,
  onOpenSettings,
  onOpenReview,
}: StudyViewProps) {
  const { soundOn, setSoundOn } = useAppearance();
  const boardRef = useBoardHandle();

  /* The chapter the course opens on, clamped to the course's own range. */
  const startIndex = Math.min(
    Math.max(0, initialChapterIndex),
    Math.max(0, course.chapters.length - 1),
  );
  /* A side line chosen on the course page opens as a sub-chapter of the line it
     belongs to, not as an excursion from the middle of the board. */
  const initialSubChapter = useMemo(
    () => buildSubChapter(course.chapters[startIndex], initialSideLine),
    [course.chapters, initialSideLine, startIndex],
  );
  const [subChapter, setSubChapter] = useState<StudySubChapter | null>(initialSubChapter);
  /* Where the reader stood in the main line before stepping into a side line. */
  const [parentCursor, setParentCursor] = useState<number | null>(null);
  const [chapterIndex, setChapterIndex] = useState(startIndex);
  const [mode, setMode] = useState<StudyMode>(initialMode);
  /* The course knows which side it is written for; the board faces that way. */
  const [orientation, setOrientation] = useState<BoardOrientation>(
    course.repertoire_color === 'b' ? 'black' : 'white',
  );
  /* Phones start with the chapter shelf folded so the board is the first thing
     on screen; tablets and desktops keep it open. */
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return window.matchMedia('(max-width: 720px)').matches;
    } catch {
      return false;
    }
  });
  const [priorityOnly, setPriorityOnly] = useState(false);
  const [showAllChapters, setShowAllChapters] = useState(false);
  const [bookmarks, setBookmarks] = useState<Set<number>>(new Set());
  const [progress, setProgress] = useState<Record<string, number>>({});
  /* Quiz results per chapter, so the rail can tell read-only from learned. */
  const [tests, setTests] = useState<Record<string, LineProgress>>({});

  const studyRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);

  const baseChapter = course.chapters[chapterIndex];
  /* A sub-chapter shadows the chapter it came from: same place in the course,
     its own line and its own progress row. Memoised because the effects below
     key off the chapter object; a fresh object each render would loop them. */
  const chapter: CourseChapter | undefined = useMemo(
    () =>
      subChapter && baseChapter
        ? {
            ...baseChapter,
            chapter_id: subChapter.id,
            title: subChapter.label,
            plies: subChapter.plies,
          }
        : baseChapter,
    [baseChapter, subChapter],
  );

  /* A chapter's side lines, each a sub-chapter of its own. They are studied
     before the chapter can be tested, so the rail list is also the checklist. */
  const sidesByChapter = useMemo(
    () => new Map(course.chapters.map((entry) => [entry.chapter_id, chapterSideLines(entry)])),
    [course.chapters],
  );
  const sides = useMemo(
    () => (baseChapter ? (sidesByChapter.get(baseChapter.chapter_id) ?? []) : []),
    [baseChapter, sidesByChapter],
  );
  const pendingSides = useMemo(
    () => sides.filter((side) => (progress[side.id] ?? -1) < side.total - 1),
    [progress, sides],
  );
  /* The chapter is a playlist of lines, not a main line with deviations: the
     main line first, then every side line in the order it branches off. It is
     complete only when every one of them has been read to its end. */
  const baseLineStats = useMemo(
    () => (baseChapter ? chapterLineStats(baseChapter, progress) : null),
    [baseChapter, progress],
  );
  const mainLineRead = baseLineStats?.lines[0]?.done ?? false;
  const linesLeft = baseLineStats ? baseLineStats.lines.length - baseLineStats.done : 0;
  const nextChapter = course.chapters[chapterIndex + 1];
  const plies = chapter?.plies ?? [];
  const startFen = chapter?.starting_fen ?? START_FEN;
  const myColor = course.repertoire_color;
  const otherColor = myColor === 'w' ? 'b' : 'w';

  /* -------------------------------- reading -------------------------------- */

  /* Cursor of the last move on the board; -1 is the chapter's first position.
     A resumed course reopens on the move the reader stopped at. */
  const [cursor, setCursor] = useState(() => {
    const lineId = initialSubChapter?.id ?? course.chapters[startIndex]?.chapter_id;
    const length = initialSubChapter?.plies.length ?? course.chapters[startIndex]?.plies.length ?? 0;
    if (!lineId || length === 0) return -1;
    const saved = readStudyProgress(course.course_id)[lineId] ?? -1;
    return Math.min(Math.max(-1, saved), length - 1);
  });
  const [auto, setAuto] = useState(true);
  const [wrong, setWrong] = useState(0);
  const [hint, setHint] = useState<BoardArrow | null>(null);
  /* Miss and hint messages float above the board. They used to sit in the
     banner, which grew by a line on every mistake and took that space from the
     board column, so the board resized under the user's hand. */
  const [flash, setFlash] = useState<{ text: string; at: number } | null>(null);
  /* A short burst when a line is read to its end, or the chapter is passed.
     The origin is the board's centre, captured once at the burst: the layer is
     fixed to the window, so the pieces can travel across the room instead of
     being clipped by the board column. */
  const [confetti, setConfetti] = useState<{
    count: number;
    origin: { x: number; y: number };
  } | null>(null);
  const showFlash = useCallback((text: string) => setFlash({ text, at: Date.now() }), []);

  /* A glance, not a banner: the toast clears itself, and a repeated message
     restarts its clock. */
  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 4200);
    return () => window.clearTimeout(timer);
  }, [flash]);

  /* -------------------------------- review --------------------------------- */

  const [quizSegment, setQuizSegment] = useState(0);
  const [quizMove, setQuizMove] = useState(0);
  const [quizAsked, setQuizAsked] = useState(0);
  const [quizClean, setQuizClean] = useState(0);
  const [quizMistakes, setQuizMistakes] = useState(0);
  const [quizHint, setQuizHint] = useState<BoardArrow | null>(null);
  const [quizMessage, setQuizMessage] = useState('Watch the reply, then play your move.');
  const [quizDone, setQuizDone] = useState(false);
  const [quizResult, setQuizResult] = useState<{
    asked: number;
    clean: number;
    percent: number;
  } | null>(null);

  const quizMistakeRef = useRef(0);
  const quizTurnFen = useRef<string | null>(null);
  const quizFinished = useRef(false);
  const quizAutoPlaying = useRef(false);
  /* Missed moves, in the order they were missed, and the repetitions left for
     the one currently on the board. */
  const quizFixRef = useRef<QuizFix[]>([]);
  const quizFixKeys = useRef<Set<string>>(new Set());
  const [fixPhase, setFixPhase] = useState<{ index: number; left: number } | null>(null);

  /* ------------------------------ derived line ----------------------------- */

  const learnPly = cursor >= 0 ? plies[cursor] : undefined;
  const learnNext = plies[cursor + 1];
  const positionFen = learnPly ? learnPly.fen_after : startFen;

  const viewLastMove: BoardMove | null = learnPly
    ? { from: learnPly.uci.slice(0, 2), to: learnPly.uci.slice(2, 4) }
    : null;

  const atEnd = plies.length > 0 && cursor >= plies.length - 1;
  const yourMove = Boolean(learnNext) && learnNext.color === myColor;
  /* Notes never stop the line: they are shown in the coach panel, and a move
     with one stays longer on the board so it can be read. */
  const canPlay = !atEnd && yourMove;

  const quizSegmentsAll = useMemo(
    () => (chapter ? chapterQuizSegments(chapter) : []),
    [chapter],
  );
  const ownSegments = useMemo(
    () => quizSegmentsAll.filter((entry) => entry.moves.some((move) => move.color === myColor)),
    [quizSegmentsAll, myColor],
  );
  const oppositeSegments = useMemo(
    () => quizSegmentsAll.filter((entry) => entry.moves.some((move) => move.color === otherColor)),
    [quizSegmentsAll, otherColor],
  );
  /* A study is usually written for one side, and the course's colour toggle can
     point at the other one. Asking the side that actually has moves beats a
     quiz that can never ask anything. */
  const switchedSide = ownSegments.length === 0 && oppositeSegments.length > 0;
  const quizSegments = switchedSide ? oppositeSegments : ownSegments;
  const quizColor = switchedSide ? otherColor : myColor;
  const quizLine = quizSegments[quizSegment];
  const quizExpected = quizLine?.moves[quizMove];
  const quizFix = fixPhase ? quizFixRef.current[fixPhase.index] : undefined;
  const quizTotal = useMemo(
    () =>
      quizSegments.reduce(
        (total, entry) => total + entry.moves.filter((move) => move.color === quizColor).length,
        0,
      ),
    [quizColor, quizSegments],
  );

  /* ------------------------------- progress ------------------------------- */

  /* Continue resumes the chapter last studied, so every chapter that reaches
     the board is recorded — including one a quiz advanced to. */
  useEffect(() => {
    if (baseChapter) writeLastChapter(course.course_id, baseChapter.chapter_id);
  }, [baseChapter, course.course_id]);

  useEffect(() => {
    setProgress(readStudyProgress(course.course_id));
    let alive = true;
    void db.line_progress
      .where('course_id')
      .equals(course.course_id)
      .toArray()
      .then((rows) => {
        if (alive) setTests(Object.fromEntries(rows.map((row) => [row.chapter_id, row])));
      })
      .catch(() => {
        if (alive) setTests({});
      });
    return () => {
      alive = false;
    };
  }, [course.course_id]);

  /* Reading progress only moves in the reading pass; a review run does not
     count as having read the chapter. */
  useEffect(() => {
    if (mode !== 'learn' || !chapter) return;
    setProgress((current) => {
      const best = Math.max(current[chapter.chapter_id] ?? -1, cursor);
      if (best === (current[chapter.chapter_id] ?? -1)) return current;
      return { ...current, [chapter.chapter_id]: best };
    });
  }, [chapter, cursor, mode]);

  /* Debounced persistence: stepping quickly leaves a single write behind. */
  useEffect(() => {
    const timer = setTimeout(() => {
      writeStudyProgress(course.course_id, progress);
    }, 400);
    return () => clearTimeout(timer);
  }, [course.course_id, progress]);

  useEffect(() => {
    if (!chapter) return;
    try {
      const raw = localStorage.getItem(bookmarkKey(course.course_id, chapter.chapter_id));
      setBookmarks(new Set(raw ? (JSON.parse(raw) as number[]) : []));
    } catch {
      setBookmarks(new Set());
    }
  }, [chapter, course.course_id]);

  const persistBookmarks = useCallback(
    (next: Set<number>) => {
      setBookmarks(next);
      if (!chapter) return;
      try {
        localStorage.setItem(
          bookmarkKey(course.course_id, chapter.chapter_id),
          JSON.stringify([...next]),
        );
      } catch {
        /* storage is optional */
      }
    },
    [chapter, course.course_id],
  );

  /* ------------------------------ navigation ------------------------------ */

  const resetReading = useCallback(() => {
    setCursor(-1);
    setAuto(true);
    setWrong(0);
    setHint(null);
    setFlash(null);
  }, []);

  const resetQuiz = useCallback(() => {
    quizFinished.current = false;
    quizMistakeRef.current = 0;
    quizTurnFen.current = null;
    quizFixRef.current = [];
    quizFixKeys.current = new Set();
    setFixPhase(null);
    setQuizSegment(0);
    setQuizMove(0);
    setQuizAsked(0);
    setQuizClean(0);
    setQuizMistakes(0);
    setQuizHint(null);
    setQuizDone(false);
    setQuizResult(null);
    setQuizMessage('Watch the reply, then play your move.');
  }, []);

  const selectChapter = useCallback(
    (index: number) => {
      setChapterIndex(index);
      /* Choosing a chapter leaves any sub-chapter behind. */
      setSubChapter(null);
      setParentCursor(null);
      resetReading();
      resetQuiz();
      /* Every chapter opens for reading. Keeping the previous pass left a
         chapter reached from review with no idea arrow, notes or side lines,
         because review hides its answers by design; review is entered from the
         chapter itself. */
      setMode('learn');
      setAuto(true);
    },
    [resetQuiz, resetReading],
  );

  const startQuiz = useCallback(() => {
    resetQuiz();
    setMode('quiz');
  }, [resetQuiz]);

  /* The pieces of the burst are laid out from the index, not from random, so a
     re-render cannot make the confetti jump mid-flight. */
  const confettiPieces = useMemo(() => {
    if (!confetti) return [];
    return Array.from({ length: confetti.count }, (_, index) => {
      const angle = (Math.PI * 2 * index) / confetti.count + (index % 5) * 0.13;
      /* The same pieces, thrown further: the widths and heights below are the
         old ones, only the flight distance grew to cross the window. */
      const spread = 250 + ((index * 41) % 250);
      const shape = index % 3;
      return {
        dx: Math.round(Math.cos(angle) * spread),
        dy: Math.round(Math.sin(angle) * spread * 0.62 - 90),
        fall: Math.round(180 + ((index * 29) % 180)),
        drift: ((index * 53) % 41) - 20,
        rot: ((index * 47) % 360) + 180,
        delay: (index % 9) * 22,
        color: CONFETTI_COLORS[index % CONFETTI_COLORS.length],
        w: shape === 0 ? 5 : shape === 1 ? 7 : 10,
        h: shape === 0 ? 12 : shape === 1 ? 7 : 4,
        radius: shape === 0 ? '1.5px' : shape === 1 ? '3px' : '2px',
        glyph: index % 11 === 5 ? CONFETTI_GLYPHS[index % CONFETTI_GLYPHS.length] : null,
      };
    });
  }, [confetti]);

  useEffect(() => {
    if (!confetti) return;
    const timer = window.setTimeout(() => setConfetti(null), 1900);
    return () => window.clearTimeout(timer);
  }, [confetti]);

  const celebrate = useCallback((size: 'line' | 'chapter') => {
    /* Motion is the point of this, so it is skipped when it is unwelcome. */
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    playTone(size === 'chapter' ? 'achievement' : 'correct');
    const box = hostRef.current?.getBoundingClientRect();
    setConfetti({
      count: size === 'chapter' ? 64 : 36,
      origin: box
        ? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
        : { x: window.innerWidth / 2, y: window.innerHeight / 2 },
    });
  }, []);

  const backToReading = useCallback(() => {
    resetQuiz();
    setMode('learn');
    setAuto(true);
  }, [resetQuiz]);

  /* The drill is only finished once the corrections are done: the score, the
     stored result and the hand-off note all happen here. */
  const finishQuiz = useCallback(() => {
    const percent = quizAsked === 0 ? 0 : Math.round((quizClean / quizAsked) * 100);
    setQuizResult({ asked: quizAsked, clean: quizClean, percent });
    setQuizDone(true);
    celebrate('chapter');
    void recordDrill(course.course_id, chapter?.chapter_id ?? '', percent)
      .then(() => db.line_progress.where('course_id').equals(course.course_id).toArray())
      .then((rows) => setTests(Object.fromEntries(rows.map((row) => [row.chapter_id, row]))))
      .catch(() => {});
    onNotify(
      percent >= 90
        ? `Chapter passed — ${percent}% clean.`
        : `Chapter reviewed — ${percent}% clean.`,
    );
  }, [celebrate, chapter, course.course_id, onNotify, quizAsked, quizClean]);

  const goTo = useCallback(
    (next: number) => {
      setAuto(false);
      setCursor(Math.max(-1, Math.min(plies.length - 1, next)));
    },
    [plies.length],
  );

  /* A side line opens as a sub-chapter of the same chapter, at the position it
     was left on. The main-line cursor is kept so closing it returns there. */
  const openSideSub = useCallback(
    (side: SideEntry) => {
      const built = buildSubChapter(baseChapter, { ply: side.plyIndex, alt: side.altIndex });
      if (!built) return;
      if (!subChapter) setParentCursor(cursor);
      setSubChapter(built);
      resetReading();
      const saved = readStudyProgress(course.course_id)[built.id] ?? -1;
      setCursor(Math.min(Math.max(-1, saved), built.plies.length - 1));
    },
    [baseChapter, course.course_id, cursor, resetReading, subChapter],
  );

  const exitSubChapter = useCallback(() => {
    const saved = baseChapter
      ? (readStudyProgress(course.course_id)[baseChapter.chapter_id] ?? -1)
      : -1;
    const length = baseChapter?.plies.length ?? 0;
    setSubChapter(null);
    setParentCursor(null);
    resetReading();
    setCursor(Math.max(-1, Math.min(length - 1, parentCursor ?? saved)));
    setAuto(false);
  }, [baseChapter, course.course_id, parentCursor, resetReading]);

  /* Testing belongs to the chapter, so a line that ends with every other line
     studied closes out of any sub-chapter and starts the review on the whole
     chapter. */
  const startChapterTest = useCallback(() => {
    if (subChapter) exitSubChapter();
    resetQuiz();
    setMode('quiz');
  }, [exitSubChapter, resetQuiz, subChapter]);

  /* The end of any line offers the next one: the main line if it is still
     unread, otherwise the next unstudied side line, and the test after that. */
  const nextLine = useCallback(() => {
    if (!mainLineRead) {
      if (subChapter) exitSubChapter();
      else goTo(0);
      return;
    }
    const next = pendingSides[0];
    if (next) {
      openSideSub(next);
      return;
    }
    startChapterTest();
  }, [exitSubChapter, goTo, mainLineRead, openSideSub, pendingSides, startChapterTest, subChapter]);

  /* ------------------------------- autoplay ------------------------------- */

  useEffect(() => {
    if (mode !== 'learn' || !auto || atEnd) return;
    const next = plies[cursor + 1];
    if (!next || next.color === myColor) return;
    const handle = boardRef.current;
    if (!handle) return;

    const at = cursor;
    const timer = window.setTimeout(() => {
      void handle.playMoves([next.uci], { intervalMs: 240 }).then((ok) => {
        if (!ok) return;
        setCursor((current) => (current === at ? current + 1 : current));
        if (at + 1 === plies.length - 1) celebrate('line');
      });
    }, AUTO_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [atEnd, auto, boardRef, celebrate, cursor, mode, myColor, plies]);

  /* Any wrong answer puts the line back where it was. */
  const settleBoard = useCallback(() => {
    boardRef.current?.reset(positionFen);
  }, [boardRef, positionFen]);

  const advanceLesson = useCallback(() => {
    const next = plies[cursor + 1];
    if (!next) return;
    const at = cursor;
    setWrong(0);
    setHint(null);
    setFlash(null);
    void boardRef.current?.playMoves([next.uci], { intervalMs: 140 }).then((ok) => {
      if (!ok) return;
      setCursor((current) => (current === at ? current + 1 : current));
      if (at + 1 === plies.length - 1) celebrate('line');
    });
  }, [boardRef, celebrate, cursor, plies]);

  const primaryAction = useCallback(() => {
    if (atEnd) {
      if (linesLeft > 0) {
        nextLine();
        return;
      }
      startChapterTest();
      return;
    }
    advanceLesson();
  }, [advanceLesson, atEnd, linesLeft, nextLine, startChapterTest]);

  const stepBack = useCallback(() => {
    /* Browsing backwards stops the auto-play, so the line does not slide out
       from under the position being read. */
    setAuto(false);
    goTo(cursor - 1);
  }, [cursor, goTo]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (mode !== 'learn') return;
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        primaryAction();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        stepBack();
      } else if (event.key === 'Home') {
        event.preventDefault();
        setAuto(false);
        goTo(-1);
      } else if (event.key === 'End') {
        event.preventDefault();
        goTo(plies.length - 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goTo, mode, plies.length, primaryAction, stepBack]);

  /* ----------------------------- board handlers ---------------------------- */

  const handleLearnMove = useCallback(
    (move: Move) => {
      if (mode !== 'learn') return;
      const expected = plies[cursor + 1];
      if (!expected || expected.color !== myColor) return;

      if (uciOf(move) === expected.uci) {
        setWrong(0);
        setHint(null);
        setFlash(null);
        setCursor(cursor + 1);
        return;
      }

      /* A legal move the line does not play still counts as a miss, and gets
         the board's illegal-move cue before the piece snaps back. */
      playSound('illegal');
      const attempts = wrong + 1;
      setWrong(attempts);
      settleBoard();

      if (attempts >= REVEAL_AFTER) {
        showFlash(`That move was ${expected.san} — playing it for you.`);
        setWrong(0);
        setHint(null);
        void boardRef.current
          ?.playMoves([expected.uci], { intervalMs: 140 })
          .then((ok) => {
            if (ok) setCursor((current) => (current === cursor ? current + 1 : current));
          });
        return;
      }

      if (attempts >= HINT_AFTER) {
        setHint(arrowFor(expected.uci, '#d8b87d'));
        showFlash(`Not that one — the piece with the arrow plays ${expected.san}.`);
        return;
      }

      showFlash('Not the move this line plays. Try again, or press Next move to see it.');
    },
    [boardRef, cursor, mode, myColor, plies, settleBoard, showFlash, wrong],
  );

  const handleQuizMove = useCallback(
    (move: Move) => {
      /* Correction pass: the same position, the right move, three times. */
      if (fixPhase) {
        const fix = quizFix;
        if (!fix) return;
        if (uciOf(move) === fix.uci) {
          const left = fixPhase.left - 1;
          if (left > 0) {
            setFixPhase({ index: fixPhase.index, left });
            return;
          }
          const nextIndex = fixPhase.index + 1;
          if (quizFixRef.current[nextIndex]) {
            setFixPhase({ index: nextIndex, left: FIX_REPS });
            return;
          }
          setFixPhase(null);
          finishQuiz();
          return;
        }
        playSound('illegal');
        playTone('wrong');
        quizMistakeRef.current += 1;
        setQuizMistakes(quizMistakeRef.current);
        boardRef.current?.reset(fix.fen);
        setQuizHint(quizMistakeRef.current >= HINT_AFTER ? arrowFor(fix.uci, '#d8b87d') : null);
        setQuizMessage(`Not that one — play ${fix.san}.`);
        return;
      }
      if (mode !== 'quiz' || quizDone || quizAutoPlaying.current) return;
      if (!quizExpected) return;

      if (uciOf(move) === quizExpected.uci) {
        setQuizAsked((value) => value + 1);
        if (quizMistakeRef.current === 0) setQuizClean((value) => value + 1);
        quizMistakeRef.current = 0;
        setQuizMistakes(0);
        setQuizHint(null);
        setQuizMessage('Correct.');
        playTone('correct');
        setQuizMove((index) => index + 1);
        return;
      }

      /* Wrong move: same illegal-move cue as the board, then take the piece
         back and let them try again. The miss is remembered for the correction
         pass at the end of the drill. */
      playSound('illegal');
      playTone('wrong');
      const fixKey = `${quizSegment}:${quizMove}`;
      if (!quizFixKeys.current.has(fixKey)) {
        quizFixKeys.current.add(fixKey);
        quizFixRef.current.push({
          fen: quizTurnFen.current ?? quizLine?.startFen ?? START_FEN,
          uci: quizExpected.uci,
          san: quizExpected.san,
        });
      }
      quizMistakeRef.current += 1;
      setQuizMistakes(quizMistakeRef.current);
      if (quizTurnFen.current) boardRef.current?.reset(quizTurnFen.current);

      if (quizMistakeRef.current >= REVEAL_AFTER) {
        setQuizMessage(`That move was ${quizExpected.san} — playing it for you.`);
        quizAutoPlaying.current = true;
        setQuizAsked((value) => value + 1);
        const expected = quizExpected.uci;
        window.setTimeout(() => {
          void boardRef.current
            ?.playMoves([expected], { intervalMs: 120 })
            .finally(() => {
              quizAutoPlaying.current = false;
              quizMistakeRef.current = 0;
              setQuizMistakes(0);
              setQuizHint(null);
              setQuizMove((index) => index + 1);
            });
        }, 520);
        return;
      }

      if (quizMistakeRef.current >= HINT_AFTER) {
        setQuizHint(arrowFor(quizExpected.uci, '#d8b87d'));
        setQuizMessage(
          `Not that one. The highlighted piece is the one — move it to ${quizExpected.uci.slice(2, 4)}.`,
        );
        return;
      }

      setQuizMessage('Not that move. Look for the piece your line moves here.');
    },
    [
      boardRef,
      finishQuiz,
      fixPhase,
      mode,
      quizDone,
      quizExpected,
      quizFix,
      quizLine,
      quizMove,
      quizSegment,
    ],
  );

  /* The review engine: advance the opponent, wait for the player, one ply at a
     time. Segment ends roll into the next line, the last one into the hand-off.
     The reset below is declared first on purpose: the board must already be on
     the segment's start position when this effect reads it. */
  useEffect(() => {
    if (mode !== 'quiz' || quizDone || fixPhase) return;
    if (!quizLine) return;
    boardRef.current?.cancelPlayback();
    boardRef.current?.reset(quizLine.startFen);
    quizMistakeRef.current = 0;
    setQuizMistakes(0);
    setQuizHint(null);
  }, [boardRef, fixPhase, mode, quizDone, quizLine]);

  useEffect(() => {
    if (mode !== 'quiz' || quizDone || fixPhase) return;
    if (!quizLine) return;
    if (!quizExpected) {
      if (quizSegment + 1 < quizSegments.length) {
        setQuizSegment((index) => index + 1);
        setQuizMove(0);
        setQuizMessage('Next line.');
        return;
      }
      if (quizFinished.current) return;
      quizFinished.current = true;
      /* Missed moves are replayed before the drill closes. */
      if (quizFixRef.current.length > 0) {
        setFixPhase({ index: 0, left: FIX_REPS });
        return;
      }
      finishQuiz();
      return;
    }

    if (quizExpected.color === quizColor) {
      quizTurnFen.current = boardRef.current?.getFen() ?? null;
      setQuizMessage('Your move.');
      return;
    }

    quizAutoPlaying.current = true;
    const timer = window.setTimeout(() => {
      void boardRef.current
        ?.playMoves([quizExpected.uci], { intervalMs: 120 })
        .finally(() => {
          quizAutoPlaying.current = false;
          setQuizMove((index) => index + 1);
        });
    }, REVIEW_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      quizAutoPlaying.current = false;
    };
  }, [
    boardRef,
    finishQuiz,
    fixPhase,
    mode,
    quizColor,
    quizDone,
    quizExpected,
    quizLine,
    quizSegment,
    quizSegments,
  ]);

  /* The correction pass: the position of the miss, the right move three times. */
  useEffect(() => {
    if (!fixPhase || !quizFix) return;
    boardRef.current?.cancelPlayback();
    boardRef.current?.reset(quizFix.fen);
    quizMistakeRef.current = 0;
    setQuizMistakes(0);
    setQuizHint(null);
    setQuizMessage(
      fixPhase.left >= FIX_REPS
        ? `Play ${quizFix.san} — three times.`
        : `Again — ${fixPhase.left} to go.`,
    );
  }, [boardRef, fixPhase, quizFix]);

  /* Passing a chapter hands over to the next one for reading, so the new
     chapter opens with its idea arrow instead of a question. */
  useEffect(() => {
    if (mode !== 'quiz' || !quizDone) return;
    const timer = window.setTimeout(() => {
      if (nextChapter) {
        selectChapter(chapterIndex + 1);
        onNotify(`Next up: ${nextChapter.title}`);
      }
    }, ADVANCE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [chapterIndex, mode, nextChapter, onNotify, quizDone, selectChapter]);

  /* --------------------------------- arrows -------------------------------- */

  /* The next move is always drawn as an arrow, so the reader can see what is
     coming; a miss hint replaces it in gold after a few wrong tries. */
  const learnArrows = useMemo<BoardArrow[]>(() => {
    if (mode !== 'learn') return [];
    if (hint) return [hint];
    const idea = arrowFor(learnNext?.uci, '#3f9a57');
    return idea ? [idea] : [];
  }, [hint, learnNext, mode]);

  const quizArrows = useMemo<BoardArrow[]>(() => (quizHint ? [quizHint] : []), [quizHint]);

  const highlights = useMemo(() => {
    const mark = mode === 'learn' ? hint : quizHint;
    if (!mark) return undefined;
    return { [mark.startSquare]: { background: 'rgba(216, 184, 125, 0.45)' } };
  }, [hint, mode, quizHint]);

  /* ------------------------------- actions -------------------------------- */

  const steps = useMemo(() => {
    const out: Array<{ start: number; end: number; label: string; san: string }> = [];
    for (let index = 0; index < plies.length; index += STEP_SIZE) {
      const end = Math.min(plies.length - 1, index + STEP_SIZE - 1);
      out.push({
        start: index,
        end,
        label: `Moves ${plies[index].move_number} to ${plies[end].move_number}`,
        san: plies
          .slice(index, end + 1)
          .map((ply) => ply.san)
          .join(' '),
      });
    }
    return out;
  }, [plies]);

  const visibleChapters = useMemo(
    () =>
      course.chapters
        .map((entry, index) => ({ entry, index }))
        .filter(({ entry }) => !priorityOnly || entry.plies.some((ply) => ply.comment)),
    [course.chapters, priorityOnly],
  );

  const chapterWindow = useMemo(() => {
    if (showAllChapters || visibleChapters.length <= CHAPTER_WINDOW) return visibleChapters;
    const active = visibleChapters.findIndex(({ index }) => index === chapterIndex);
    const start = Math.max(
      0,
      Math.min(
        active < 0 ? 0 : active - Math.floor(CHAPTER_WINDOW / 2),
        visibleChapters.length - CHAPTER_WINDOW,
      ),
    );
    return visibleChapters.slice(start, start + CHAPTER_WINDOW);
  }, [chapterIndex, showAllChapters, visibleChapters]);

  /* Learned needs both halves of the loop: read to the end and tested. */
  const learnedChapters = useMemo(() => {
    const learned = new Set<string>();
    for (const entry of course.chapters) {
      const tested = tests[entry.chapter_id]?.attempts ?? 0;
      if (chapterLearned(entry, progress[entry.chapter_id], tested)) learned.add(entry.chapter_id);
    }
    return learned;
  }, [course.chapters, progress, tests]);

  /* Review owes the chapters that have been through the loop but are not yet
     mastered (three clean passes); a chapter nobody has opened is new work. */
  const dueChapters = useMemo(
    () =>
      course.chapters.filter((entry) => {
        const row = tests[entry.chapter_id];
        return (row?.attempts ?? 0) > 0 && (row?.mastery ?? 0) < 3;
      }).length,
    [course.chapters, tests],
  );

  const coursePercent =
    course.chapters.length === 0
      ? 0
      : Math.round((learnedChapters.size / course.chapters.length) * 100);

  const copyText = useCallback(
    async (text: string, message: string) => {
      try {
        await navigator.clipboard.writeText(text);
        onNotify(message);
      } catch {
        onNotify('Clipboard is unavailable in this browser.', 'error');
      }
    },
    [onNotify],
  );

  const handleFullscreen = () => {
    const element = studyRef.current;
    if (!element) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else
      void element
        .requestFullscreen?.()
        .catch(() => onNotify('Full screen was blocked.', 'error'));
  };

  const handleAnalyse = () => {
    if (!chapter) return;
    void copyText(chapterToPgn(chapter), 'Line copied — paste it into Game review.');
    onOpenReview();
  };

  const handleShare = () => {
    if (!chapter) return;
    void copyText(chapterToPgn(chapter), 'Chapter PGN copied to the clipboard.');
  };

  if (!chapter) {
    return (
      <div className="study study--empty">
        <p>This course has no chapters.</p>
        <button type="button" className="secondary-btn" onClick={onExit}>
          Back to library
        </button>
      </div>
    );
  }

  /* Chess speak, not parser speak: a line is counted in moves, and the active
     move is labelled with its number and the side that plays it. */
  const moveLabel = (ply: CoursePly | undefined): string =>
    ply ? `Move ${ply.move_number}${ply.color === 'b' ? '…' : '.'}` : 'Start';
  const depthTotal = Math.ceil(plies.length / 2);
  const movesLabel = (count: number): string => `${count} move${count === 1 ? '' : 's'}`;
  const depthSummary =
    moveLabel(learnPly) === 'Start'
      ? `Start · ${movesLabel(depthTotal)}`
      : `${moveLabel(learnPly)} of ${depthTotal}`;

  /* The line's own status, in one sentence. */
  const learnPrompt = (() => {
    if (plies.length === 0) {
      return 'This chapter starts from a position — study it, then step through the notes.';
    }
    if (cursor < 0) {
      if (yourMove) return `Your move — play the first ${sideName(myColor)} move of this line.`;
      return auto
        ? 'The board starts the line. Your moves are yours to play.'
        : 'Read the position, then press Next move.';
    }
    if (atEnd && linesLeft > 0) {
      const done = subChapter ? 'Side line' : 'Main line';
      return `${done} done. ${linesLeft} line${
        linesLeft === 1 ? '' : 's'
      } left in this chapter — next line.`;
    }
    if (atEnd) {
      return subChapter
        ? 'Last line done. Test the chapter — the other side plays itself and you answer.'
        : 'Line complete. Test it — the other side plays itself and you answer.';
    }
    if (!auto) return 'Auto-play is paused. Press Next move to step, or Play to let it run.';
    if (yourMove) return `Your move — play the ${sideName(myColor)} move in this line.`;
    return 'Playing on…';
  })();

  const primaryLabel = atEnd
    ? linesLeft > 0
      ? 'Next line'
      : 'Test chapter'
    : 'Next move';

  const primaryDisabled = plies.length === 0;

  /* Testing closes the chapter, so every line in it is read first. */
  const canTest = !subChapter && linesLeft === 0 && plies.length > 0;

  const quizPercent = quizTotal === 0 ? 0 : Math.round((quizAsked / quizTotal) * 100);

  return (
    <div className={`study${collapsed ? ' is-collapsed' : ''}`} ref={studyRef}>
      <h1 className="visually-hidden">
        {mode === 'quiz' ? 'Reviewing' : 'Studying'} {course.title}
      </h1>

      {/* ------------------------------- rail ------------------------------- */}
      <aside className="study__rail" aria-label="Course chapters">
        <header className="study__rail-head">
          <button
            type="button"
            className="study__icon"
            onClick={onExit}
            title="Back to course overview"
            aria-label="Back to course overview"
          >
            ←
          </button>
          {!collapsed && (
            <div className="study__rail-title">
              <span>{mode === 'quiz' ? 'Review' : 'Course'}</span>
              <strong title={course.title}>{course.title}</strong>
            </div>
          )}
          <button
            type="button"
            className="study__icon"
            onClick={() => setCollapsed((current) => !current)}
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Expand chapter panel' : 'Collapse chapter panel'}
            title={collapsed ? 'Expand chapter panel' : 'Collapse chapter panel'}
          >
            {collapsed ? '»' : '«'}
          </button>
        </header>

        {collapsed ? (
          <div className="study__rail-mini" aria-hidden="true">
            <span>{course.chapters.length}</span>
            <em>chapters</em>
          </div>
        ) : (
          <>
            <label className="study__switch">
              <input
                type="checkbox"
                checked={priorityOnly}
                onChange={(event) => setPriorityOnly(event.target.checked)}
              />
              <span>Priority lines</span>
              <em>
                {course.chapters.filter((entry) => entry.plies.some((ply) => ply.comment)).length}
              </em>
            </label>

            <div className="study__course-progress">
              <div className="study__course-progress-row">
                <span>
                  <strong>{learnedChapters.size}</strong> of {course.chapters.length} learned
                </span>
                {dueChapters > 0 && <em>{dueChapters} due</em>}
              </div>
              <div
                className="study__course-progress-bar"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={coursePercent}
                aria-label="Course progress"
              >
                <span style={{ width: `${coursePercent}%` }} />
              </div>
            </div>

            <div className="study__chapter-shelf">
              <div className="study__chapters-head">
                <h3>Chapters</h3>
                <span>{visibleChapters.length}</span>
              </div>

              <div className="study__chapters">
                {chapterWindow.map(({ entry, index }) => {
                  const chapterStats = chapterLineStats(entry, progress);
                  const percent = chapterStats.percent;
                  const tested = (tests[entry.chapter_id]?.attempts ?? 0) > 0;
                  const isDue = tested && (tests[entry.chapter_id]?.mastery ?? 0) < 3;
                  /* The chapter being read opens into its lines — main line
                     first, then every written side line — each with its state. */
                  const showLines =
                    index === chapterIndex && mode === 'learn' && chapterStats.lines.length > 1;
                  return (
                    <div key={entry.chapter_id} className="study__chapter-group">
                      <button
                        type="button"
                        className={`study__chapter${index === chapterIndex ? ' is-active' : ''}`}
                        aria-current={index === chapterIndex}
                        onClick={() => selectChapter(index)}
                      >
                        <span className="study__chapter-top">
                          <span className="study__chapter-name">{entry.title}</span>
                          {isDue ? (
                            <span className="study__chapter-learned is-due">Review</span>
                          ) : learnedChapters.has(entry.chapter_id) ? (
                            <span className="study__chapter-learned">Learned</span>
                          ) : null}
                          {chapterStats.complete && (
                            <span className="study__chapter-done" aria-label="Chapter complete">
                              ✓
                            </span>
                          )}
                          <span className="study__chapter-pct">{percent}%</span>
                        </span>
                        <span className="study__chapter-bar">
                          <span style={{ width: `${percent}%` }} />
                        </span>
                        <span className="study__chapter-meta">
                          {Math.ceil(entry.plies.length / 2)} moves · {entry.result}
                        </span>
                      </button>
                      {showLines && (
                        <div className="study__lines">
                          {chapterStats.lines.map((line) => {
                            const isMain = line.kind === 'main';
                            const current = isMain ? !subChapter : subChapter?.id === line.id;
                            return (
                              <button
                                key={line.id}
                                type="button"
                                className={`study__line-row${line.done ? ' is-done' : ''}${
                                  current ? ' is-current' : ''
                                }`}
                                aria-current={current ? 'true' : undefined}
                                title={line.label}
                                onClick={() => {
                                  if (isMain) {
                                    if (subChapter) exitSubChapter();
                                    return;
                                  }
                                  const side = sides.find((entrySide) => entrySide.id === line.id);
                                  if (side) openSideSub(side);
                                }}
                              >
                                <span className="study__line-node" aria-hidden="true">
                                  {line.done ? '✓' : ''}
                                </span>
                                <span className="study__line-label">{line.label}</span>
                                <span className="study__line-meta">
                                  {line.done
                                    ? 'done'
                                    : line.percent > 0
                                      ? `${line.percent}%`
                                      : `${line.moves} move${line.moves === 1 ? '' : 's'}`}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
                {visibleChapters.length === 0 && (
                  <p className="study__rail-empty">No annotated chapters in this course.</p>
                )}
              </div>

              {visibleChapters.length > CHAPTER_WINDOW && (
                <button
                  type="button"
                  className="study__chapters-toggle"
                  onClick={() => setShowAllChapters((current) => !current)}
                >
                  {showAllChapters
                    ? 'Show fewer chapters'
                    : `Show all ${visibleChapters.length} chapters`}
                </button>
              )}
            </div>

            {mode === 'learn' ? (
              <div className="study__steps">
                <h3>Steps in this chapter</h3>
                <div className="study__step-list">
                  {steps.map((step) => {
                    const done = cursor >= step.end;
                    return (
                      <button
                        key={step.start}
                        type="button"
                        className={`study__step${done ? ' is-done' : ''}${
                          cursor >= step.start && cursor <= step.end ? ' is-current' : ''
                        }`}
                        onClick={() => goTo(step.end)}
                      >
                        <span className="study__step-label">{step.label}</span>
                        <span className="study__step-san" title={step.san}>
                          {step.san}
                        </span>
                        <span className="study__step-dot" aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="study__steps">
                <h3>This run</h3>
                <dl className="study__run-stats">
                  <div>
                    <dt>Answered</dt>
                    <dd>
                      {quizAsked}/{quizTotal}
                    </dd>
                  </div>
                  <div>
                    <dt>Clean</dt>
                    <dd>{quizClean}</dd>
                  </div>
                  <div>
                    <dt>Lines</dt>
                    <dd>
                      {Math.min(quizSegment + 1, Math.max(1, quizSegments.length))}/
                      {quizSegments.length}
                    </dd>
                  </div>
                </dl>
                <button type="button" className="study__chapters-toggle" onClick={backToReading}>
                  ← Back to reading this chapter
                </button>
              </div>
            )}
          </>
        )}
      </aside>

      {/* ------------------------------- stage ------------------------------ */}
      <div className="study__stage">
        <div className="study__board-head">
          <div className="study__board-head-title">
            <strong title={chapter.title}>{chapter.title}</strong>
            <span>
                              {subChapter ? 'Sub-chapter · ' : ''}
              {mode === 'quiz' ? 'Review · ' : ''}
              {mode === 'quiz'
                ? fixPhase
                  ? `Fixing ${fixPhase.index + 1} of ${quizFixRef.current.length}`
                  : `${quizAsked}/${quizTotal} moves`
                : depthSummary}
            </span>
          </div>
          {mode === 'learn' && (
            <button
              type="button"
              className="study__mode-btn"
              onClick={startQuiz}
              disabled={!canTest}
              title={
                canTest
                  ? 'Test this chapter — the same board, no answers'
                  : subChapter
                    ? 'Back to the chapter before testing it'
                    : 'Study every side line before testing this chapter'
              }
            >
              Review
            </button>
          )}
        </div>

        <div className="study__board-host">
          {/* Exactly the board, centred in the column: the drawing layer and the
              click-to-square maths both ride on this box, so they stay aligned
              at every scale. */}
          <div className="study__board-frame" ref={hostRef}>
            <BoardSlot
              props={{
                fen: mode === 'learn' ? positionFen : undefined,
                orientation,
                interactive:
                  mode === 'learn'
                    ? canPlay
                    : !quizDone && (fixPhase ? true : quizExpected?.color === quizColor),
                arrows: mode === 'learn' ? learnArrows : quizArrows,
                highlights,
                lastMove: mode === 'learn' ? viewLastMove : null,
                highlightLastMove: true,
                onMove: mode === 'learn' ? handleLearnMove : handleQuizMove,
              }}
            />
            {confetti && (
              <span
                className={`study__confetti${confetti.count > 40 ? ' is-big' : ''}`}
                aria-hidden="true"
                style={
                  {
                    '--ox': `${confetti.origin.x}px`,
                    '--oy': `${confetti.origin.y}px`,
                  } as CSSProperties
                }
              >
                <span className="study__confetti-glow" />
                {confettiPieces.map((piece, index) => (
                  <i
                    key={index}
                    className={piece.glyph ? 'is-glyph' : undefined}
                    style={
                      {
                        '--dx': `${piece.dx}px`,
                        '--dy': `${piece.dy}px`,
                        '--fall': `${piece.fall}px`,
                        '--drift': `${piece.drift}px`,
                        '--rot': `${piece.rot}deg`,
                        '--delay': `${piece.delay}ms`,
                        '--w': `${piece.w}px`,
                        '--h': `${piece.h}px`,
                        '--radius': piece.radius,
                        background: piece.glyph ? 'transparent' : piece.color,
                        color: piece.color,
                      } as CSSProperties
                    }
                  >
                    {piece.glyph}
                  </i>
                ))}
              </span>
            )}
          </div>
        </div>

        {mode === 'quiz' && (
          <div className="study__board-tools study__board-tools--quiet">
            <span>No hints in review — the line is yours.</span>
          </div>
        )}

        <div className="study__banner">
          {mode === 'quiz' ? (
            <>
              <p>
                {quizDone && quizResult ? (
                  <strong>
                    {quizResult.percent}% clean — {nextChapter ? `next: ${nextChapter.title}` : 'the end of the course'}.
                  </strong>
                ) : (
                  quizMessage
                )}
              </p>
              <div className="study__banner-actions">
                {quizDone ? (
                  <button type="button" className="secondary-btn" onClick={onExit}>
                    Course overview
                  </button>
                ) : (
                  <button type="button" className="secondary-btn" onClick={backToReading}>
                    Read instead
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="study__banner-copy">
                <p>
                  {learnPrompt}
                </p>
              </div>
              <div className="study__banner-actions">
                <button
                  type="button"
                  className={`study__tool study__auto${auto ? ' is-on' : ''}`}
                  aria-pressed={auto}
                  onClick={() => setAuto((current) => !current)}
                  title={auto ? 'Pause the auto-play' : 'Let the line play itself'}
                >
                  {auto ? '❚❚ Auto' : '▶ Auto'}
                </button>
                <button
                  type="button"
                  className="study__nav"
                  onClick={stepBack}
                  disabled={cursor <= -1}
                  aria-label="Previous move"
                >
                  ‹
                </button>
                <button
                  type="button"
                  className="study__next"
                  onClick={primaryAction}
                  disabled={primaryDisabled}
                >
                  {primaryLabel}
                  <span className="study__next-chevron" aria-hidden="true">
                    ›
                  </span>
                </button>
              </div>
              {flash && (
                <div className="study__flash" role="status" aria-live="polite">
                  {flash.text}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* ------------------------------- panel ------------------------------ */}
      <aside className="study__panel" aria-label={mode === 'quiz' ? 'Review' : 'Notation and coaching'}>
        {mode === 'quiz' ? (
          <>
            <header className="study__panel-head">
              <div>
                <span className="study__eyebrow">
                  {fixPhase
                    ? `Correction ${fixPhase.index + 1} of ${quizFixRef.current.length}`
                    : `Line ${quizSegments.length === 0 ? 0 : quizSegment + 1} of ${quizSegments.length}`}
                </span>
                <strong className="study__depth-label">
                  {fixPhase && quizFix
                    ? `${quizFix.san} · ${fixPhase.left} left`
                    : quizTotal === 0
                      ? 'Nothing to ask'
                      : `${quizAsked} of ${quizTotal} answered`}
                </strong>
              </div>
              <div className="study__panel-actions">
                <button
                  type="button"
                  className="study__icon"
                  onClick={() => setOrientation((current) => (current === 'white' ? 'black' : 'white'))}
                  title="Flip board"
                  aria-label="Flip board"
                >
                  ⇅
                </button>
              </div>
            </header>

            <div className="study__depth" aria-hidden="true">
              <span style={{ width: `${quizPercent}%` }} />
            </div>

            <div className="study__quiz">
              <p className="study__quiz-title">{quizLine?.label ?? 'Your line'}</p>
              <p className="study__quiz-msg" aria-live="polite">
                {quizDone && quizResult
                  ? `${quizResult.clean} of ${quizResult.asked} moves answered cleanly.`
                  : quizMessage}
              </p>
              <dl className="study__run-stats study__run-stats--wide">
                <div>
                  <dt>Move</dt>
                  <dd>
                    {Math.min(quizAsked + 1, quizTotal)} / {quizTotal}
                  </dd>
                </div>
                <div>
                  <dt>Clean</dt>
                  <dd>{quizClean}</dd>
                </div>
                <div>
                  <dt>Tries</dt>
                  <dd>{quizMistakes}</dd>
                </div>
              </dl>
              <p className="study__quiz-hint">
                The other side answers by itself. Wrong moves come back to you, so you can
                find the right piece.
              </p>
              {switchedSide && (
                <p className="study__quiz-hint study__quiz-hint--warn">
                  This chapter has no {sideName(myColor)} moves, so review asks for{' '}
                  {sideName(quizColor)}. Switch the course side in the library to test it the
                  other way round.
                </p>
              )}
            </div>

            <footer className="study__toolbar">
              <button
                type="button"
                className="study__icon"
                onClick={onOpenSettings}
                title="Settings"
                aria-label="Settings"
              >
                ⚙
              </button>
              <button
                type="button"
                className={`study__icon${soundOn ? ' is-on' : ''}`}
                aria-pressed={soundOn}
                onClick={() => setSoundOn(!soundOn)}
                title={soundOn ? 'Mute sounds' : 'Unmute sounds'}
                aria-label={soundOn ? 'Mute sounds' : 'Unmute sounds'}
              >
                {soundOn ? '◉' : '◌'}
              </button>
              <button
                type="button"
                className="study__icon"
                onClick={handleFullscreen}
                title="Full screen"
                aria-label="Full screen"
              >
                ⛶
              </button>
              <button
                type="button"
                className="study__icon"
                onClick={backToReading}
                title="Back to reading this chapter"
                aria-label="Back to reading this chapter"
              >
                ✎
              </button>
            </footer>
          </>
        ) : (
          <>
            <header className="study__panel-head">
              <div>
                <span className="study__eyebrow">Line depth</span>
                <strong className="study__depth-label">{depthSummary}</strong>
              </div>
              <div className="study__panel-actions">
                <button
                  type="button"
                  className={`study__icon${learnPly && bookmarks.has(cursor) ? ' is-on' : ''}`}
                  onClick={() => {
                    if (!learnPly) return;
                    const next = new Set(bookmarks);
                    if (next.has(cursor)) next.delete(cursor);
                    else next.add(cursor);
                    persistBookmarks(next);
                  }}
                  disabled={!learnPly}
                  aria-pressed={Boolean(learnPly && bookmarks.has(cursor))}
                  title="Bookmark this move"
                  aria-label="Bookmark this move"
                >
                  {learnPly && bookmarks.has(cursor) ? '★' : '☆'}
                </button>
                <button
                  type="button"
                  className="study__icon"
                  onClick={startQuiz}
                  disabled={!canTest}
                  title={
                    canTest ? 'Test this chapter' : 'Study every side line before testing'
                  }
                  aria-label="Test this chapter"
                >
                  ▶
                </button>
              </div>
            </header>

            <div className="study__depth" aria-hidden="true">
              <span
                style={{ width: `${plies.length ? ((cursor + 1) / plies.length) * 100 : 0}%` }}
              />
            </div>

            <div className="study__moves" role="group" aria-label="Main line">
              {plies.map((ply, index) => {
                const current = index === cursor;
                const past = index < cursor;
                const marked = bookmarks.has(index);
                return (
                  <button
                    key={`${ply.uci}-${index}`}
                    type="button"
                    className={`study__ply${current ? ' is-current' : ''}${past ? ' is-past' : ''}${
                      marked ? ' is-marked' : ''
                    }`}
                    onClick={() => goTo(index)}
                  >
                    {ply.color === 'w' && <span className="study__ply-no">{ply.move_number}.</span>}
                    <span className="study__ply-san">{ply.san}</span>
                    <span className="study__ply-nag">{annotate(ply)}</span>
                    {ply.comment && (
                      <span
                        className="study__ply-note"
                        aria-label="has a note"
                      />
                    )}
                  </button>
                );
              })}
              {plies.length === 0 && (
                <p className="study__rail-empty">Position only.</p>
              )}
            </div>

            <div className="study__coach">
              <h3>Why this move</h3>
              {learnPly?.comment ? (
                <blockquote className="study__note">
                  <span className="study__note-head">
                    {learnPly.color === 'w'
                      ? `${learnPly.move_number}.`
                      : `${learnPly.move_number}…`}{' '}
                    {learnPly.san}
                  </span>
                  <StreamText text={learnPly.comment} />
                </blockquote>
              ) : (
                <p>
                  {cursor < 0
                    ? 'The line starts here. The board plays it on, noting why each move is played.'
                    : 'No note on this move. Press Next move to keep the line going.'}
                </p>
              )}
            </div>

            <footer className="study__toolbar">
              <button
                type="button"
                className="study__icon"
                onClick={onOpenSettings}
                title="Settings"
                aria-label="Settings"
              >
                ⚙
              </button>
              <button
                type="button"
                className="study__icon"
                onClick={() => setOrientation((current) => (current === 'white' ? 'black' : 'white'))}
                title="Flip board"
                aria-label="Flip board"
              >
                ⇅
              </button>
              <button
                type="button"
                className={`study__icon${soundOn ? ' is-on' : ''}`}
                aria-pressed={soundOn}
                onClick={() => setSoundOn(!soundOn)}
                title={soundOn ? 'Mute sounds' : 'Unmute sounds'}
                aria-label={soundOn ? 'Mute sounds' : 'Unmute sounds'}
              >
                {soundOn ? '◉' : '◌'}
              </button>
              <button
                type="button"
                className="study__icon"
                onClick={handleFullscreen}
                title="Full screen"
                aria-label="Full screen"
              >
                ⛶
              </button>
              <button
                type="button"
                className="study__icon"
                onClick={handleAnalyse}
                title="Analyse this line in Game review"
                aria-label="Analyse this line in Game review"
              >
                ⌕
              </button>
              <button
                type="button"
                className="study__icon"
                onClick={handleShare}
                title="Copy chapter PGN"
                aria-label="Copy chapter PGN"
              >
                ⇪
              </button>
            </footer>
          </>
        )}
            </aside>
    </div>
  );
}

export default memo(StudyView);
