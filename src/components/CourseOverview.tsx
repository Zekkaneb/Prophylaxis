import { memo, useEffect, useMemo, useState } from 'react';
import { assetUrl } from '../assets/assetUrl';
import {
  chapterLearned,
  chapterLineStats,
  courseStats,
  readLastChapter,
  readStudyProgress,
} from '../courses/courseService';
import { coverPieceFor, coverPieceImage } from '../courses/coverPiece';
import { openingTag, type OpeningTag } from '../courses/openingTag';
import { db, type LineProgress } from '../db';
import type { PgnCourseRecord } from '../courses/types';
import type { StudyMode } from './StudyView';
import './CourseOverview.css';

/**
 * The course page, before the board.
 *
 * Chessable opens a course on the course itself — cover, overall progress, the
 * one action that continues it, and the chapter list with each line's status —
 * and only then hands you the trainer. This is that screen: the library's card
 * and the study view's rail both lead here, so no course starts at move one of
 * chapter one by accident.
 *
 * Continue resumes the chapter last studied (`readLastChapter`, written by
 * `StudyView`), falling back to the first chapter not yet learned. Review serves
 * the queue: chapters read and tested but still short of mastery.
 */

/* A written alternative listed under the chapter it belongs to, so side lines
   read as the chapters' own sub-sections rather than hidden extras. */
interface SideRow {
  key: string;
  plyIndex: number;
  altIndex: number;
  label: string;
  moves: number;
  /** Reading progress through the whole line (main line, then the branch). */
  percent: number;
  done: boolean;
  comment: string;
}

interface ChapterRow {
  index: number;
  chapterId: string;
  title: string;
  moves: number;
  result: string;
  percent: number;
  /** Every line in the chapter has been read to its end. */
  complete: boolean;
  due: boolean;
  learned: boolean;
  started: boolean;
  state: 'new' | 'progress' | 'complete' | 'learned' | 'due';
  /** ECO code and name, when the line says which opening it is. */
  opening: OpeningTag | null;
  sides: SideRow[];
}

export interface CourseOverviewProps {
  course: PgnCourseRecord;
  /** Back to the library. */
  onBack: () => void;
  /** Open the board on this chapter, in this pass. */
  onStart: (mode: StudyMode, chapterIndex: number) => void;
  /** Open one written side line directly, from the chapter that holds it. */
  onStartSide: (chapterIndex: number, plyIndex: number, altIndex: number) => void;
}

const STATE_LABEL: Record<ChapterRow['state'], string> = {
  new: 'New',
  progress: 'In progress',
  complete: 'Complete',
  learned: 'Learned',
  due: 'Review',
};

function moveCount(chapter: PgnCourseRecord['chapters'][number]): number {
  return Math.ceil(chapter.plies.length / 2);
}

function CourseOverview({ course, onBack, onStart, onStartSide }: CourseOverviewProps) {
  const [tests, setTests] = useState<Record<string, LineProgress>>({});

  useEffect(() => {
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

  const progress = useMemo(() => readStudyProgress(course.course_id), [course.course_id]);
  const stats = useMemo(() => courseStats(course), [course]);

  const view = useMemo(() => {
    const rows: ChapterRow[] = course.chapters.map((chapter, index) => {
      const row = tests[chapter.chapter_id];
      const attempts = row?.attempts ?? 0;
      const reached = progress[chapter.chapter_id] ?? -1;
      /* The chapter is its lines: complete only when every one is read. */
      const lineStats = chapterLineStats(chapter, progress);
      const complete = lineStats.complete;
      const learned =
        complete && chapterLearned(chapter, progress[chapter.chapter_id], attempts);
      /* Seen and tested but not mastered: review still owes this chapter. */
      const due = attempts > 0 && (row?.mastery ?? 0) < 3;
      const started =
        reached >= 0 || attempts > 0 || lineStats.lines.some((line) => line.saved >= 0);
      const percent = lineStats.percent;
      const state: ChapterRow['state'] = due
        ? 'due'
        : learned
          ? 'learned'
          : complete
            ? 'complete'
            : started
              ? 'progress'
              : 'new';
      const sides: SideRow[] = [];
      chapter.plies.forEach((ply, plyIndex) => {
        (ply.alternatives ?? []).forEach((alt, altIndex) => {
          if (alt.plies.length === 0) return;
          /* The sub-chapter runs the main line up to the replaced move, then the
             branch, and its progress row is keyed the same way. */
          const lineLength = plyIndex + alt.plies.length;
          const saved =
            progress[`${chapter.chapter_id}::side::${plyIndex}::${altIndex}`] ?? -1;
          sides.push({
            key: `${chapter.chapter_id}:${plyIndex}:${altIndex}`,
            plyIndex,
            altIndex,
            /* Chess notation for the branch, anchored to the move it replaces. */
            label: `${ply.move_number}${ply.color === 'w' ? '.' : '…'} ${alt.san} instead of ${ply.san}`,
            moves: Math.ceil(alt.plies.length / 2),
            percent:
              lineLength === 0 ? 0 : Math.round(((saved + 1) / lineLength) * 100),
            done: lineLength > 0 && saved >= lineLength - 1,
            comment: alt.comment,
          });
        });
      });

      return {
        index,
        chapterId: chapter.chapter_id,
        title: chapter.title,
        moves: moveCount(chapter),
        result: chapter.result,
        percent,
        complete,
        due,
        learned,
        started,
        state,
        opening: openingTag(chapter),
        sides,
      };
    });

    const lastId = readLastChapter(course.course_id);
    const last = rows.find((row) => row.chapterId === lastId);
    const continueRow = last ?? rows.find((row) => !row.learned) ?? rows[rows.length - 1];
    const dueRows = rows.filter((row) => row.due);
    const learnedCount = rows.filter((row) => row.learned).length;
    const started = rows.some((row) => row.started);
    const percent = rows.length === 0 ? 0 : Math.round((learnedCount / rows.length) * 100);

    return { rows, continueRow, dueRows, learnedCount, started, percent };
  }, [course.chapters, course.course_id, progress, tests]);

  const piece = coverPieceFor(course);
  const side = course.repertoire_color;
  const canStart = Boolean(view.continueRow);
  const firstDue = view.dueRows[0];

  return (
    <div className="page course-overview">
      <div className="course-overview__bar">
        <button type="button" className="course-overview__back" onClick={onBack}>
          <span aria-hidden="true">←</span> Courses
        </button>
      </div>

      <header className="course-overview__hero">
        <div className="course-overview__cover" data-side={side} aria-hidden="true">
          <img src={assetUrl(coverPieceImage(piece, side))} alt="" />
        </div>

        <div className="course-overview__copy">
          <p className="eyebrow">Course</p>
          <h1>{course.title}</h1>
          <p className="course-overview__meta">
            <span className={`course-overview__side`} data-side={side}>
              {side === 'b' ? '♟ Black' : '♙ White'}
            </span>
            <span>
              {stats.chapters} chapter{stats.chapters === 1 ? '' : 's'}
            </span>
            <span>
              {Math.ceil(stats.plies / 2)} move{Math.ceil(stats.plies / 2) === 1 ? '' : 's'}
            </span>
            <span title={course.source_name}>{course.source_name}</span>
          </p>

          <div className="course-overview__progress">
            <div
              className="course-overview__bar-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={view.percent}
              aria-label={`${course.title} progress`}
            >
              <span style={{ width: `${view.percent}%` }} />
            </div>
            <span className="course-overview__percent">
              {view.learnedCount}/{stats.chapters} learned
            </span>
            {view.dueRows.length > 0 && (
              <span className="course-overview__due">{view.dueRows.length} due</span>
            )}
          </div>

          <div className="course-overview__actions">
            <button
              type="button"
              className="primary-btn"
              disabled={!canStart}
              onClick={() =>
                view.continueRow && onStart('learn', view.continueRow.index)
              }
            >
              {view.started ? 'Continue training' : 'Start course'}
            </button>
            <button
              type="button"
              className="secondary-btn"
              disabled={!firstDue}
              onClick={() => firstDue && onStart('quiz', firstDue.index)}
              title={
                firstDue
                  ? `Review “${firstDue.title}” — ${view.dueRows.length} chapter${view.dueRows.length === 1 ? '' : 's'} due`
                  : 'Nothing is waiting on review'
              }
            >
              Review due
              {view.dueRows.length > 0 && (
                <span className="course-overview__count">{view.dueRows.length}</span>
              )}
            </button>
          </div>

          {view.continueRow && (
            <p className="course-overview__resume">
              {view.started ? 'Pick up at' : 'Starts with'}{' '}
              <strong>
                {view.continueRow.index + 1}. {view.continueRow.title}
              </strong>
            </p>
          )}
        </div>
      </header>

      <section className="course-overview__chapters" aria-labelledby="course-chapters-heading">
        <div className="course-overview__chapters-head">
          <h2 id="course-chapters-heading">Chapters</h2>
          <span>{stats.chapters}</span>
        </div>

        {view.rows.length === 0 ? (
          <p className="course-overview__empty">This course has no chapters.</p>
        ) : (
          <ol className="course-overview__list">
            {view.rows.map((row) => (
              <li key={row.chapterId}>
                <button
                  type="button"
                  className="course-overview__chapter"
                  onClick={() => onStart('learn', row.index)}
                  aria-label={`Study chapter ${row.index + 1}: ${row.title}`}
                >
                  <span className="course-overview__chapter-no">
                    {String(row.index + 1).padStart(2, '0')}
                  </span>
                  <span className="course-overview__chapter-main">
                    <span className="course-overview__chapter-top">
                      <strong>{row.title}</strong>
                      {row.opening && (
                        <span className="course-overview__opening" title={row.opening.name}>
                          {row.opening.eco}
                        </span>
                      )}
                      <em data-state={row.state}>{STATE_LABEL[row.state]}</em>
                    </span>
                    <span className="course-overview__chapter-meta">
                      {row.opening?.name ? `${row.opening.name} · ` : ''}
                      {row.moves} move{row.moves === 1 ? '' : 's'} · {row.result} ·{' '}
                      {row.percent}% read
                      {row.sides.length > 0
                        ? ` · ${row.sides.length} side line${row.sides.length === 1 ? '' : 's'}`
                        : ''}
                    </span>
                    <span className="course-overview__chapter-bar" aria-hidden="true">
                      <span style={{ width: `${row.percent}%` }} />
                    </span>
                  </span>
                  <span className="course-overview__chapter-go" aria-hidden="true">
                    ›
                  </span>
                </button>

                {row.sides.length > 0 && (
                  <ul className="course-overview__subs" aria-label={`Side lines in ${row.title}`}>
                    {row.sides.map((side) => (
                      <li key={side.key}>
                        <button
                          type="button"
                          className="course-overview__sub"
                          onClick={() => onStartSide(row.index, side.plyIndex, side.altIndex)}
                          title={side.comment || undefined}
                        >
                          <span className="course-overview__sub-mark" aria-hidden="true">
                            └
                          </span>
                          <span className="course-overview__sub-label">{side.label}</span>
                          <span className="course-overview__sub-meta">
                            {side.done ? '✓ ' : ''}
                            {side.moves} move{side.moves === 1 ? '' : 's'}
                            {side.percent > 0 && !side.done ? ` · ${side.percent}%` : ''}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

export default memo(CourseOverview);
