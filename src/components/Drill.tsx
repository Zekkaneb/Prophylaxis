import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import LineQuiz, { type QuizResult } from './LineQuiz';
import {
  chapterLearned,
  chapterQuizNotes,
  chapterQuizSegments,
  chapterReviewed,
  lineKey,
  listCourses,
  readStudyProgress,
  recordDrill,
} from '../courses/courseService';
import { openingTag, type OpeningTag } from '../courses/openingTag';
import type { CourseChapter, PgnCourseRecord } from '../courses/types';
import { db, type LineProgress } from '../db';
import './Drill.css';

/** A line is due when it was never passed, or has not been seen for two days. */
const DUE_AFTER_MS = 2 * 24 * 60 * 60 * 1000;
const DRILL_BATCH = 6;

interface DrillRow {
  course: PgnCourseRecord;
  chapter: CourseChapter;
  progress: LineProgress | undefined;
  questions: number;
  /** Main line plus every written side line. */
  lines: number;
  /** The chapter was read to its last move. */
  reviewed: boolean;
  /** Read to the end *and* tested — the only way a line is marked learned. */
  learned: boolean;
  due: boolean;
  opening: OpeningTag | null;
}

const MASTERY_LABEL = ['Unseen', 'Learning', 'Mastered'] as const;

function formatAgo(timestamp: number | undefined): string {
  if (!timestamp) return 'never drilled';
  const minutes = Math.round((Date.now() - timestamp) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}

/** Consecutive days with at least one drill, counting back from today. */
function practiceStreak(rows: LineProgress[]): number {
  const days = new Set(
    rows
      .map((row) => row.last_drilled)
      .filter((stamp): stamp is number => Boolean(stamp))
      .map((stamp) => new Date(stamp).toDateString()),
  );
  const cursor = new Date();
  /* A streak is not broken until a full day has gone by without practice. */
  if (!days.has(cursor.toDateString())) cursor.setDate(cursor.getDate() - 1);
  let streak = 0;
  while (days.has(cursor.toDateString())) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

export interface DrillProps {
  /** Goes to the Courses library, where lines are imported. */
  onBrowseCourses: () => void;
  onNotify: (message: string, tone?: 'success' | 'error') => void;
}

/**
 * Drill: the spaced-repetition front door.
 *
 * The top bar answers three questions at once — how much is reviewed, how clean
 * the answers are, and whether today continues a streak. Below it, the lines are
 * cards grouped by the repertoire colour they belong to, each with its opening,
 * mastery and the one action that matters. Opening one hands the whole screen to
 * the board.
 */
function DrillComponent({ onBrowseCourses, onNotify }: DrillProps) {
  const [courses, setCourses] = useState<PgnCourseRecord[]>([]);
  const [progress, setProgress] = useState<Record<string, LineProgress>>({});
  /* Reading progress lives in localStorage, one record per course. */
  const [review, setReview] = useState<Record<string, Record<string, number>>>({});
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState<{ course: PgnCourseRecord; chapter: CourseChapter } | null>(
    null,
  );

  const refresh = useCallback(async () => {
    try {
      const [rows, progressRows] = await Promise.all([listCourses(), db.line_progress.toArray()]);
      setCourses(rows);
      setProgress(Object.fromEntries(progressRows.map((row) => [row.id, row])));
      setReview(
        Object.fromEntries(
          rows.map((course) => [course.course_id, readStudyProgress(course.course_id)]),
        ),
      );
    } catch (cause) {
      onNotify(`Could not read drill history: ${(cause as Error).message}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const rows = useMemo<DrillRow[]>(() => {
    const list: DrillRow[] = [];
    for (const course of courses) {
      for (const chapter of course.chapters) {
        if (chapter.plies.length === 0) continue;
        const entry = progress[lineKey(course.course_id, chapter.chapter_id)];
        const segments = chapterQuizSegments(chapter);
        const questions = segments.reduce(
          (sum, segment) =>
            sum + segment.moves.filter((move) => move.color === course.repertoire_color).length,
          0,
        );
        if (questions === 0) continue;
        const reached = review[course.course_id]?.[chapter.chapter_id];
        const reviewed = chapterReviewed(chapter, reached);
        list.push({
          course,
          chapter,
          progress: entry,
          questions,
          lines: segments.length,
          reviewed,
          learned: chapterLearned(chapter, reached, entry?.attempts ?? 0),
          due:
            !entry ||
            entry.mastery < 3 ||
            !entry.last_drilled ||
            Date.now() - entry.last_drilled > DUE_AFTER_MS,
          opening: openingTag(chapter),
        });
      }
    }
    return list.sort((a, b) => {
      const seenA = a.progress?.last_drilled ?? 0;
      const seenB = b.progress?.last_drilled ?? 0;
      if (seenA !== seenB) return seenA - seenB;
      return a.chapter.title.localeCompare(b.chapter.title);
    });
  }, [courses, progress, review]);

  const dueRows = rows.filter((row) => row.due);
  const reviewedCount = rows.filter((row) => (row.progress?.attempts ?? 0) > 0).length;
  const accuracy = reviewedCount
    ? Math.round(
        rows.reduce((sum, row) => sum + (row.progress?.last_percent ?? 0), 0) / reviewedCount,
      )
    : 0;
  const streak = useMemo(() => practiceStreak(Object.values(progress)), [progress]);

  const groups = useMemo(
    () =>
      (
        [
          { key: 'w', label: 'White repertoire' },
          { key: 'b', label: 'Black repertoire' },
        ] as const
      )
        .map((group) => ({
          ...group,
          rows: rows.filter((row) => row.course.repertoire_color === group.key),
        }))
        .filter((group) => group.rows.length > 0),
    [rows],
  );

  /* The next thing worth doing: stalest unpassed line, newest course first. */
  const startNext = useCallback(() => {
    const next = (dueRows.length > 0 ? dueRows : rows)[0];
    if (!next) {
      onNotify('Import a course first — there is nothing to drill yet.', 'error');
      return;
    }
    setActive({ course: next.course, chapter: next.chapter });
  }, [dueRows, onNotify, rows]);

  const handleFinish = useCallback(
    (result: QuizResult) => {
      if (!active) return;
      void recordDrill(active.course.course_id, active.chapter.chapter_id, result.percent)
        .then(() => {
          onNotify(`Drill saved — ${result.percent}% clean.`);
          return refresh();
        })
        .catch((cause: Error) => onNotify(`Could not save that drill: ${cause.message}`, 'error'));
    },
    [active, onNotify, refresh],
  );

  if (active) {
    const segments = chapterQuizSegments(active.chapter);
    /* The complete card offers the next line due, so a session continues with
       one click (or Space) instead of a menu. */
    const rest = rows.filter((row) => row.chapter.chapter_id !== active.chapter.chapter_id);
    const nextRow = rest.find((row) => row.due) ?? rest[0];
    const handOff = () => {
      if (!nextRow) {
        setActive(null);
        onNotify('Every line is passed. Nothing else is due right now.');
        return;
      }
      setActive({ course: nextRow.course, chapter: nextRow.chapter });
      onNotify(`Line passed — next up: ${nextRow.chapter.title}`);
    };

    return (
      <LineQuiz
        key={`${active.course.course_id}:${active.chapter.chapter_id}`}
        segments={segments}
        color={active.course.repertoire_color}
        title={active.chapter.title}
        subtitle={`${active.course.title} · drill`}
        opening={openingTag(active.chapter)}
        notes={chapterQuizNotes(active.chapter)}
        onFinish={handleFinish}
        onExit={() => setActive(null)}
        onNextChapter={handOff}
        nextLabel={nextRow?.chapter.title ?? 'the next line'}
      />
    );
  }

  return (
    <div className="page page--drill">
      <header className="drill-head">
        <div className="drill-head__copy">
          <p className="eyebrow">Drill</p>
          <h1>
            Keep the lines <em>sharp.</em>
          </h1>
          <p className="subheading">
            The other side plays itself; you answer from memory. What you missed comes back
            first.
          </p>
        </div>
        <div className="drill-head__actions">
          <button
            type="button"
            className="primary-btn"
            onClick={startNext}
            disabled={rows.length === 0}
          >
            {dueRows.length > 0
              ? `Review ${Math.min(dueRows.length, DRILL_BATCH)} due line${Math.min(dueRows.length, DRILL_BATCH) === 1 ? '' : 's'}`
              : 'Drill a line'}
          </button>
          <button type="button" className="secondary-btn" onClick={onBrowseCourses}>
            Courses
          </button>
        </div>
      </header>

      <dl className="drill-stats">
        <div className="drill-stats__cell">
          <dt>Lines reviewed</dt>
          <dd>
            {loading ? '—' : reviewedCount}
            <span className="drill-stats__of">of {loading ? '—' : rows.length}</span>
          </dd>
        </div>
        <div className="drill-stats__cell">
          <dt>Accuracy</dt>
          <dd>{loading ? '—' : `${accuracy}%`}</dd>
        </div>
        <div className="drill-stats__cell">
          <dt>Day streak</dt>
          <dd>
            {loading ? '—' : streak}
            {streak > 0 && <span className="drill-stats__flame" aria-hidden="true">✦</span>}
          </dd>
        </div>
        <div className="drill-stats__cell">
          <dt>Due now</dt>
          <dd>{loading ? '—' : dueRows.length}</dd>
        </div>
      </dl>

      {rows.length === 0 ? (
        <div className="drill-empty">
          <p>
            Nothing to drill yet. Import a PGN study in Courses, read a line, then press
            <strong> Test chapter</strong> — passing it puts the line here.
          </p>
          <button type="button" className="secondary-btn" onClick={onBrowseCourses}>
            Go to Courses
          </button>
        </div>
      ) : (
        groups.map((group) => (
          <section key={group.key} className="drill-group" aria-label={group.label}>
            <div className="drill-group__head">
              <h2>{group.label}</h2>
              <span>{group.rows.length} lines</span>
            </div>
            <div className="drill-cards">
              {group.rows.map((row) => {
                const mastery = row.progress?.mastery ?? 0;
                const state = !row.progress ? 0 : mastery >= 3 ? 2 : 1;
                return (
                  <article
                    key={lineKey(row.course.course_id, row.chapter.chapter_id)}
                    className="drill-card"
                    data-state={MASTERY_LABEL[state].toLowerCase()}
                  >
                    <div className="drill-card__top">
                      <span className="drill-card__eco">{row.opening?.eco ?? '—'}</span>
                      {row.due && <span className="drill-card__due">Due</span>}
                      <span className="drill-card__state">{MASTERY_LABEL[state]}</span>
                    </div>
                    <h3>{row.chapter.title}</h3>
                    <p className="drill-card__opening">
                      {row.opening?.name || row.course.title}
                    </p>
                    <p className="drill-card__meta">
                      {row.questions} move{row.questions === 1 ? '' : 's'} · {row.lines} line
                      {row.lines === 1 ? '' : 's'} · {formatAgo(row.progress?.last_drilled)}
                    </p>
                    <div
                      className="drill-card__mastery"
                      aria-label={`Mastery ${mastery} of 3`}
                      title={`Mastery ${mastery} of 3`}
                    >
                      <span style={{ width: `${(mastery / 3) * 100}%` }} />
                    </div>
                    <div className="drill-card__foot">
                      <span>
                        {row.progress ? `${row.progress.last_percent}% clean` : 'Not drilled yet'}
                      </span>
                      <button
                        type="button"
                        className="secondary-btn"
                        onClick={() => setActive({ course: row.course, chapter: row.chapter })}
                      >
                        Drill
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        ))
      )}
    </div>
  );
}

export default memo(DrillComponent);
