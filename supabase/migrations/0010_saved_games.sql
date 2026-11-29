-- Saved Games: event files, one row per collection of finished games.
--
-- A file is a row in `sync_rows` like any other user-owned row, so the only
-- server-side change it needs is its name in the allow-list. Without this the
-- push is refused with `sync_rows_known_table` and the file stays queued on the
-- device that made it.

alter table public.sync_rows
  drop constraint if exists sync_rows_known_table;

alter table public.sync_rows
  add constraint sync_rows_known_table check (
    table_name in (
      'pgn_courses',
      'custom_lessons',
      'line_progress',
      'lesson_progress',
      'saved_reviews',
      'played_games',
      'active_game',
      'puzzle_sets',
      'puzzle_cycles',
      'puzzle_attempts',
      'woodpecker_sets',
      'prefs',
      'user_ratings',
      'user_titles',
      'game_files'
    )
  );
