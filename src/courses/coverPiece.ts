/**
 * Course covers: the single chess piece a study wears.
 *
 * The piece is read from the study's name (a King's Indian gets a king, the
 * Sicilian a knight, the London a pawn) and can be overridden per course. The
 * matching is deliberately keyword-based: recognisable names should look right,
 * and anything unrecognised still gets a stable piece of its own instead of
 * every unknown file sharing one cover.
 */

/** Pickable pieces, in board order. */
export const COVER_PIECES = ['king', 'queen', 'rook', 'bishop', 'knight', 'pawn'] as const;

export type CoverPiece = (typeof COVER_PIECES)[number];

/** `knight` → `Knight`, the only label the picker needs. */
export function coverPieceLabel(piece: CoverPiece): string {
  return piece[0].toUpperCase() + piece.slice(1);
}

/** First match wins, so the named pieces come before the generic ones. */
const RULES: Array<[RegExp, CoverPiece]> = [
  [/\bking/i, 'king'],
  [/\bqueen/i, 'queen'],
  [/\brook/i, 'rook'],
  [/\bbishop|\bitalian\b|\bruy lopez|\bspanish\b/i, 'bishop'],
  [
    /\bknight|\bsicilian|\bnajdorf|\bnimzo|\breti\b|\br[eé]ti|\balekhine|\bpirc\b|\bgr[üu]nfeld|\bcaro/i,
    'knight',
  ],
  [
    /\bpawn|\blondon\b|\bfrench\b|\bdutch\b|\bslav|\bcatalan|\bbenoni|\benglish\b|\bgambit/i,
    'pawn',
  ],
];

/** The piece an opening's name suggests, stable for the same name. */
export function detectCoverPiece(title: string): CoverPiece {
  for (const [pattern, piece] of RULES) {
    if (pattern.test(title)) return piece;
  }
  let hash = 7;
  for (let index = 0; index < title.length; index += 1) {
    hash = (hash * 31 + title.charCodeAt(index)) % 9973;
  }
  return COVER_PIECES[hash % COVER_PIECES.length];
}

/** The course's chosen piece, else the one its opening suggests. */
export function coverPieceFor(course: { title: string; cover_piece?: CoverPiece }): CoverPiece {
  return course.cover_piece ?? detectCoverPiece(course.title);
}

const LETTER: Record<CoverPiece, string> = {
  king: 'K',
  queen: 'Q',
  rook: 'R',
  bishop: 'B',
  knight: 'N',
  pawn: 'P',
};

/**
 * Bundled flat-2D artwork, so the cover reads as drawn rather than
 * photographic. The tile is painted in the side's colour, so the piece takes
 * the opposite ink: a black piece on the ivory White tile, a white piece on the
 * ink Black tile.
 */
export function coverPieceImage(piece: CoverPiece, side: 'w' | 'b'): string {
  return `pieces/neo/${side === 'w' ? 'b' : 'w'}${LETTER[piece]}.svg`;
}
