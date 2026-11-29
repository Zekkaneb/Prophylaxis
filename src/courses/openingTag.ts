/**
 * Opening tags for the course page.
 *
 * A chapter often carries `ECO` / `Opening` headers; when it does not (the
 * bundled samples and many study exports do not), the first moves identify it
 * well enough. The table is a longest-prefix match, so a Najdorf line reads as
 * B90 rather than as "Sicilian".
 */

import type { CourseChapter } from './types';

export interface OpeningTag {
  /** ECO code, e.g. `C50`. */
  eco: string;
  /** Human name, e.g. `Italian Game`. May be empty for a bare header code. */
  name: string;
}

interface Opening {
  moves: string[];
  eco: string;
  name: string;
}

/* The openings a repertoire actually starts with, deepest lines last. */
const OPENINGS: Opening[] = [
  { moves: ['e4'], eco: 'B00', name: "King's Pawn Opening" },
  { moves: ['e4', 'c5'], eco: 'B20', name: 'Sicilian Defence' },
  { moves: ['e4', 'c5', 'Nf3', 'd6'], eco: 'B50', name: 'Sicilian Defence' },
  { moves: ['e4', 'c5', 'Nf3', 'Nc6'], eco: 'B30', name: 'Sicilian, Old Sicilian' },
  { moves: ['e4', 'c5', 'Nc3'], eco: 'B23', name: 'Sicilian, Closed' },
  {
    moves: ['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'a6'],
    eco: 'B90',
    name: 'Sicilian, Najdorf',
  },
  { moves: ['e4', 'c6'], eco: 'B10', name: 'Caro-Kann Defence' },
  { moves: ['e4', 'e6'], eco: 'C00', name: 'French Defence' },
  { moves: ['e4', 'd5'], eco: 'B01', name: 'Scandinavian Defence' },
  { moves: ['e4', 'd6'], eco: 'B07', name: 'Pirc Defence' },
  { moves: ['e4', 'Nf6'], eco: 'B02', name: 'Alekhine Defence' },
  { moves: ['e4', 'g6'], eco: 'B06', name: 'Modern Defence' },
  { moves: ['e4', 'e5'], eco: 'C20', name: "King's Pawn Game" },
  { moves: ['e4', 'e5', 'f4'], eco: 'C33', name: "King's Gambit" },
  { moves: ['e4', 'e5', 'Bc4'], eco: 'C23', name: "Bishop's Opening" },
  { moves: ['e4', 'e5', 'Nc3'], eco: 'C25', name: 'Vienna Game' },
  { moves: ['e4', 'e5', 'Nf3', 'Nf6'], eco: 'C42', name: 'Petrov Defence' },
  { moves: ['e4', 'e5', 'Nf3', 'd6'], eco: 'C41', name: 'Philidor Defence' },
  { moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4'], eco: 'C50', name: 'Italian Game' },
  { moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5'], eco: 'C60', name: 'Ruy Lopez' },
  { moves: ['e4', 'e5', 'Nf3', 'Nc6', 'd4'], eco: 'C44', name: 'Scotch Game' },

  { moves: ['d4'], eco: 'A40', name: "Queen's Pawn Opening" },
  { moves: ['d4', 'd5'], eco: 'D00', name: "Queen's Pawn Game" },
  { moves: ['d4', 'd5', 'c4'], eco: 'D06', name: "Queen's Gambit" },
  { moves: ['d4', 'd5', 'c4', 'e6'], eco: 'D30', name: "Queen's Gambit Declined" },
  { moves: ['d4', 'd5', 'c4', 'c6'], eco: 'D10', name: 'Slav Defence' },
  { moves: ['d4', 'd5', 'c4', 'dxc4'], eco: 'D20', name: "Queen's Gambit Accepted" },
  { moves: ['d4', 'Nf6'], eco: 'A45', name: 'Indian Game' },
  { moves: ['d4', 'Nf6', 'c4', 'e6'], eco: 'E00', name: 'Indian Game' },
  {
    moves: ['d4', 'Nf6', 'c4', 'e6', 'Nc3', 'Bb4'],
    eco: 'E20',
    name: 'Nimzo-Indian Defence',
  },
  { moves: ['d4', 'Nf6', 'c4', 'g6'], eco: 'E60', name: "King's Indian Defence" },
  { moves: ['d4', 'f5'], eco: 'A80', name: 'Dutch Defence' },
  { moves: ['d4', 'e6'], eco: 'A40', name: 'Horwitz Defence' },

  { moves: ['c4'], eco: 'A10', name: 'English Opening' },
  { moves: ['c4', 'e5'], eco: 'A20', name: 'English, Reversed Sicilian' },
  { moves: ['Nf3'], eco: 'A04', name: 'Réti Opening' },
  { moves: ['Nf3', 'd5'], eco: 'A06', name: 'Réti Opening' },
  { moves: ['g3'], eco: 'A00', name: 'Benko Opening' },
  { moves: ['b3'], eco: 'A01', name: 'Nimzo-Larsen Attack' },
  { moves: ['f4'], eco: 'A02', name: "Bird's Opening" },
];

const CODE_NAMES = new Map(OPENINGS.map((opening) => [opening.eco, opening.name]));

/** `0-0` is how PGN writes castling; the table uses the SAN spelling. */
function normalise(san: string): string {
  return san
    .replace(/[+#!?]+$/, '')
    .replace(/^0-0-0$/, 'O-O-O')
    .replace(/^0-0$/, 'O-O');
}

/**
 * The opening a chapter plays, from its headers or its first moves.
 * `null` when neither says anything useful.
 */
export function openingTag(chapter: CourseChapter): OpeningTag | null {
  const headers = chapter.headers ?? {};
  const declared = headers.ECO?.trim().toUpperCase();
  if (declared && /^[A-E]\d{2}$/.test(declared)) {
    return {
      eco: declared,
      name: headers.Opening?.trim() || CODE_NAMES.get(declared) || '',
    };
  }

  const line = chapter.plies.map((ply) => normalise(ply.san));
  let best: Opening | null = null;
  for (const opening of OPENINGS) {
    if (opening.moves.length > line.length) continue;
    if (!opening.moves.every((move, index) => line[index] === move)) continue;
    if (!best || opening.moves.length > best.moves.length) best = opening;
  }
  return best ? { eco: best.eco, name: best.name } : null;
}
