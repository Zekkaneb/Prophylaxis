/**
 * The courses that ship with the app.
 *
 * Every `*.pgn` in `./library/` is compiled in: add a file there and it is in
 * the library for every visitor, signed in or not. Nothing else needs editing —
 * the folder is read at build time, so a new course is one file and a rebuild.
 *
 * A file is parsed by the same importer an upload goes through
 * (`parseCoursePgn`), so chapters, notes, side lines, reading progress and
 * drills behave exactly as they do for a course the user brings themselves.
 * The one difference: these are not this device's records, so they cannot be
 * edited, recoloured or deleted.
 *
 * What a file should carry:
 *   • `[StudyName "…"]` — the course title (falls back to `[Event]`, then the
 *     file name);
 *   • `[ChapterName "…"]` on each game — the chapter title (falls back to the
 *     players, then "Chapter N");
 *   • `[Orientation "white"|"black"]` — the side the study teaches, which is
 *     what the quiz asks for. Without the tag, a `-black` in the file name is
 *     honoured; otherwise the course studies White.
 * Comments (`{ … }`) become the coaching notes, and `( … )` variations become
 * the drillable side lines.
 */

export interface StarterCourse {
  /** Fixed id, prefixed `starter-` so the service can recognise it. */
  course_id: string;
  /** Original file name, shown where a course's source is named. */
  source_name: string;
  /** Used only when the PGN declares no `[Orientation]` tag. */
  repertoire_color: 'w' | 'b';
  pgn: string;
}

/* Read eagerly and raw: the PGN text is part of the bundle, so a course is
   available on the first paint instead of after a fetch. */
const FILES = import.meta.glob('./library/*.pgn', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export const STARTER_COURSES: readonly StarterCourse[] = Object.entries(FILES)
  .map(([path, pgn]) => {
    const name = baseName(path);
    return {
      course_id: `starter-${slug(name)}`,
      source_name: name,
      repertoire_color: /black/i.test(name.replace(/\.[^.]+$/, '')) ? 'b' : 'w',
      pgn,
    } satisfies StarterCourse;
  })
  /* File name order, so the library reads the same on every build. */
  .sort((a, b) => a.course_id.localeCompare(b.course_id));
