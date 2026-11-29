import { useEffect, useMemo, useRef, useState } from 'react';
import { listCourses } from '../courses/courseService';
import type { PgnCourseRecord } from '../courses/types';
import './SearchPalette.css';

/**
 * The rail's search row opens this palette instead of holding a text field.
 *
 * It searches the library twice over: a course by its title, and a line by the
 * chapter title it was imported under. Choosing a line opens its course at that
 * chapter, so a search ends on the board rather than on a filtered list.
 */

/** One row of the result list. */
interface Hit {
  key: string;
  kind: 'Course' | 'Line';
  courseId: string;
  /** `null` opens the course page; a number opens that chapter. */
  chapterIndex: number | null;
  title: string;
  subtitle: string;
}

/** Enough to scan without turning the palette into a second library page. */
const MAX_HITS = 12;
const MAX_COURSES = 6;

function courseHit(course: PgnCourseRecord): Hit {
  const chapters = course.chapters.length;
  return {
    key: course.course_id,
    kind: 'Course',
    courseId: course.course_id,
    chapterIndex: null,
    title: course.title,
    subtitle: `${chapters} chapter${chapters === 1 ? '' : 's'}${
      course.eco ? ` · ECO ${course.eco}` : ''
    }`,
  };
}

export interface SearchPaletteProps {
  open: boolean;
  onClose: () => void;
  /** A chosen hit: the course page, or the chapter it names. */
  onOpen: (courseId: string, chapterIndex: number | null) => void;
  onBrowse: () => void;
}

export default function SearchPalette({ open, onClose, onOpen, onBrowse }: SearchPaletteProps) {
  const [courses, setCourses] = useState<PgnCourseRecord[] | null>(null);
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  /* Every open starts clean, with the caret already in the field. */
  useEffect(() => {
    if (!open) return;
    setText('');
    setActive(0);
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  /* The library is parsed once and kept for the session; opening the palette a
     second time is instant. A failure still opens the panel, with the hint. */
  useEffect(() => {
    if (!open || courses) return;
    let cancelled = false;
    void listCourses()
      .then((rows) => {
        if (!cancelled) setCourses(rows);
      })
      .catch(() => {
        if (!cancelled) setCourses([]);
      });
    return () => {
      cancelled = true;
    };
  }, [courses, open]);

  const hits = useMemo<Hit[]>(() => {
    if (!courses) return [];
    const needle = text.trim().toLowerCase();

    /* An empty field offers the library itself, newest rooms first. */
    if (!needle) return courses.slice(0, MAX_COURSES).map(courseHit);

    const found: Hit[] = [];
    const courseMatches = courses.filter(
      (course) =>
        course.title.toLowerCase().includes(needle) ||
        course.source_name.toLowerCase().includes(needle),
    );
    for (const course of courseMatches.slice(0, MAX_COURSES)) found.push(courseHit(course));

    /* Then the lines: every chapter the query names, under its course. */
    for (const course of courses) {
      for (const [index, chapter] of course.chapters.entries()) {
        if (!chapter.title.toLowerCase().includes(needle)) continue;
        found.push({
          key: `${course.course_id}:${chapter.chapter_id}`,
          kind: 'Line',
          courseId: course.course_id,
          chapterIndex: index,
          title: chapter.title,
          subtitle: course.title,
        });
        if (found.length >= MAX_HITS) return found;
      }
    }
    return found.slice(0, MAX_HITS);
  }, [courses, text]);

  /* Removal or a fresh query can leave the cursor past the new list. */
  const index = Math.min(active, Math.max(0, hits.length - 1));

  function choose(hit: Hit) {
    onOpen(hit.courseId, hit.chapterIndex);
  }

  if (!open) return null;

  return (
    <div className="search-palette">
      <button
        type="button"
        className="search-palette__scrim"
        aria-label="Close search"
        onClick={onClose}
      />
      <div
        className="search-palette__panel"
        role="dialog"
        aria-modal="true"
        aria-label="Search courses and lines"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          }
        }}
      >
        <div className="search-palette__field">
          <span aria-hidden="true">⌕</span>
          <input
            ref={inputRef}
            type="search"
            value={text}
            placeholder="Search courses and lines…"
            aria-label="Search courses and lines"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            onChange={(event) => {
              setText(event.target.value);
              setActive(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActive(Math.min(index + 1, hits.length - 1));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActive(Math.max(index - 1, 0));
              } else if (event.key === 'Enter') {
                event.preventDefault();
                const hit = hits[index];
                if (hit) choose(hit);
                else if (text.trim()) onBrowse();
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>

        <div className="search-palette__body">
          {courses === null ? (
            <p className="search-palette__empty">Reading your library…</p>
          ) : hits.length === 0 ? (
            <p className="search-palette__empty">
              Nothing matches “{text.trim()}”.{' '}
              <button type="button" className="search-palette__link" onClick={onBrowse}>
                Browse the library
              </button>
            </p>
          ) : (
            <ul className="search-palette__hits">
              {hits.map((hit, position) => (
                <li key={hit.key}>
                  <button
                    type="button"
                    className={`search-palette__hit${position === index ? ' is-active' : ''}`}
                    onPointerEnter={() => setActive(position)}
                    onClick={() => choose(hit)}
                  >
                    <span className="search-palette__kind" data-kind={hit.kind.toLowerCase()}>
                      {hit.kind}
                    </span>
                    <span className="search-palette__text">
                      <strong>{hit.title}</strong>
                      <small>{hit.subtitle}</small>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="search-palette__footer">
          <span className="search-palette__hint">
            <kbd>↑</kbd>
            <kbd>↓</kbd> to move · <kbd>↵</kbd> to open
          </span>
          <button type="button" className="search-palette__link" onClick={onBrowse}>
            Browse the library
          </button>
        </div>
      </div>
    </div>
  );
}
