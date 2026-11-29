/**
 * Which side a PGN study is written for.
 *
 * Lichess study exports carry the chapter's board orientation as
 * `[Orientation "white"]` (the legacy app read the same tag), and other
 * exporters copy it. A course is one row with one side, so a file that
 * declares both sides is read as the majority — a tie goes to White — and a
 * file that declares none returns `null`, which leaves the importer's chosen
 * side in place.
 */

export type StudySide = 'w' | 'b';

function sideFromValue(value: string): StudySide | null {
  const cleaned = value.trim().toLowerCase();
  if (cleaned === 'black' || cleaned === 'b') return 'b';
  if (cleaned === 'white' || cleaned === 'w') return 'w';
  return null;
}

/* Exports are not consistent about tag case, and a PGN header is just a record
   of strings, so match the name case-insensitively. */
function orientationTag(headers: Record<string, string>): string | null {
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === 'orientation') return value;
  }
  return null;
}

/** The side one game declares, or `null` when it carries no usable tag. */
export function orientationOfHeaders(headers: Record<string, string>): StudySide | null {
  const value = orientationTag(headers);
  return value === null ? null : sideFromValue(value);
}

/** The side a whole file declares, or `null` when no game declares one. */
export function orientationOfGames(
  games: ReadonlyArray<{ headers: Record<string, string> }>,
): StudySide | null {
  let white = 0;
  let black = 0;
  for (const game of games) {
    const side = orientationOfHeaders(game.headers);
    if (side === 'w') white += 1;
    else if (side === 'b') black += 1;
  }
  if (white === 0 && black === 0) return null;
  return black > white ? 'b' : 'w';
}
