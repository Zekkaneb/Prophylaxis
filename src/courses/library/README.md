# Included courses

Every `.pgn` file in this folder ships with the app. Drop one here, rebuild, and
it appears in Courses for everyone — no account needed, nothing stored per user.

## Adding a course

1. Put the file here, named the way you want it to sort, e.g.
   `sicilian-najdorf-black.pgn`.
2. Optional but recommended — tag it so the titles and the side are right:

   ```
   [Event "Sicilian Defence"]
   [StudyName "Sicilian — Najdorf"]      ← course title
   [ChapterName "English Attack"]        ← chapter title (one game per chapter)
   [Orientation "black"]                 ← the side the study teaches
   [Result "*"]

   1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 {…note…} 5. Nc3 a6 (5... g6 {…}) *
   ```

3. Rebuild (`npm run build`, or just reload the dev server).

## How the file is read

- One PGN game = one chapter. `[ChapterName]` is the chapter title, else the
  players, else `Chapter N`.
- `{ … }` comments are the coaching notes shown beside each move.
- `( … )` variations become drillable side lines.
- `[Orientation "black"]` sets the side the quiz asks for. Without the tag, a
  `-black` in the file name is used; otherwise the course studies White.
- Lichess study exports work as they come: they already carry `Orientation` and
  one game per chapter.

A file that fails to parse is skipped with a console warning; the rest of the
library still loads.

## Not here

A course a player imports from the Courses screen is stored on their device (and
synced to their account) — it is private to them, and lives in IndexedDB, not in
this folder.
