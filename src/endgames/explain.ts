/**
 * Why an endgame puzzle works.
 *
 * A puzzle's theme tags say what kind of ending it is; the module's concept says
 * what the whole lesson is about; the solution line says what actually happens.
 * This module turns those three into the short explanation the trainer shows —
 * the topic, the idea in one sentence, and the finished line once the student
 * has solved it (or asked for the answer).
 *
 * Nothing here invents chess: the line is replayed with chess.js from the same
 * FEN and UCI sequence the board uses, and the wording is chosen from the tags
 * the puzzle actually carries.
 */

import { Chess } from 'chess.js';
import type { EndgamePuzzle } from '../components/EndgameTrainer';

export interface PuzzleExplanation {
  /** Short label for the topic, e.g. `Rook endgame · mate in 3`. */
  topic: string;
  /** One sentence: what the solver should be looking for. */
  idea: string;
  /** The full solution in algebraic notation, or '' when it cannot be replayed. */
  line: string;
  /** Every solver move in order, unnumbered. */
  moves: string[];
}

const TOPIC_LABELS: Record<string, string> = {
  stalemate: 'Stalemate',
  rookEndgame: 'Rook endgame',
  queenEndgame: 'Queen endgame',
  queenRookEndgame: 'Queen and rook',
  pawnEndgame: 'Pawn endgame',
  bishopEndgame: 'Bishop endgame',
  knightEndgame: 'Knight endgame',
  zugzwang: 'Zugzwang',
  promotion: 'Promotion',
  advancedPawn: 'Advanced pawn',
  defensiveMove: 'Defence',
  quietMove: 'Quiet move',
  sacrifice: 'Sacrifice',
  skewer: 'Skewer',
  fork: 'Fork',
  pin: 'Pin',
  discoveredAttack: 'Discovered attack',
  deflection: 'Deflection',
  hangingPiece: 'Hanging piece',
};

const IDEAS: Record<string, string> = {
  stalemate:
    'The defender has no legal move and is not in check. Count their squares before every move — the winning try is often the one that leaves them one.',
  zugzwang:
    'Whoever must move here gets worse. Improve the position without giving the defender a useful move, and let them run out of them.',
  promotion:
    'Get the pawn home. Clear the promotion square first, then push — a promotion that is immediately captured wins nothing.',
  advancedPawn:
    'The pawn on the sixth or seventh decides the ending. Support it, or blockade theirs, before anything else.',
  quietMove:
    'No check, no capture — the strongest move is the one that improves the position. Look for the move that takes a square away.',
  defensiveMove:
    'This one is about holding, not winning. Find the move that keeps the draw alive rather than the one that looks active.',
  sacrifice:
    'Give material to reach a won ending. The point is the resulting position, not the material count.',
  skewer: 'Line the king and a piece up on one line; the check forces the king away and the piece falls.',
  fork: 'One move attacks two things at once — find the square where the pieces cannot both be saved.',
};

function labelFor(tag: string): string | null {
  const direct = TOPIC_LABELS[tag];
  if (direct) return direct;
  const mate = /^mateIn(\d)$/.exec(tag);
  if (mate) return `Mate in ${mate[1]}`;
  if (tag === 'mate') return 'Forced mate';
  return null;
}

/** Tags in a stable, readable order: the endgame family first, then the tactic. */
function orderedThemes(themes: readonly string[] | undefined): string[] {
  if (!themes || themes.length === 0) return [];
  const rank = (tag: string): number => {
    if (tag === 'stalemate' || /^mateIn\d$/.test(tag)) return 0;
    if (tag === 'mate') return 1;
    if (tag.endsWith('Endgame') || tag === 'endgame') return 2;
    return 3;
  };
  return [...themes].sort((a, b) => rank(a) - rank(b));
}

/**
 * Replays the puzzle and writes the whole line the way a scoresheet would:
 * `1… Rd8+ 2. Kg1 Rh8#`. The setup move belongs to the defender, so the line
 * starts with their move number.
 */
function replayLine(puzzle: EndgamePuzzle): { line: string; moves: string[] } {
  const tokens = puzzle.moves.trim().split(/\s+/).filter(Boolean);
  let game: Chess;
  try {
    game = new Chess(puzzle.fen);
  } catch {
    return { line: '', moves: [] };
  }

  const parts: string[] = [];
  const moves: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const uci = tokens[index];
    const before = game.fen().split(' ');
    const turn = before[1];
    const number = before[5];
    try {
      const played = game.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        ...(uci.length === 5 ? { promotion: uci[4] } : {}),
      });
      if (turn === 'w') parts.push(`${number}. ${played.san}`);
      else parts.push(index === 0 ? `${number}… ${played.san}` : played.san);
      if (index > 0) moves.push(played.san);
    } catch {
      break;
    }
  }

  return { line: parts.join(' '), moves };
}

/**
 * The explanation shown beside the board. `concept` is the module's own line,
 * used when the tags do not suggest anything more specific.
 */
export function explainPuzzle(
  puzzle: EndgamePuzzle,
  concept?: string,
): PuzzleExplanation {
  const themes = orderedThemes(puzzle.themes);
  const allLabels = themes
    .map(labelFor)
    .filter((label): label is string => Boolean(label))
    .filter((label, index, all) => all.indexOf(label) === index);
  /* "Mate in 2" already says it is forced; the generic mate tag would just
     repeat it. */
  const labels = (allLabels.some((label) => label.startsWith('Mate in'))
    ? allLabels.filter((label) => label !== 'Forced mate')
    : allLabels
  ).slice(0, 2);

  const replay = replayLine(puzzle);
  const mateTag = themes.find((tag) => /^mateIn\d$/.test(tag));
  const primary = themes.find((tag) => IDEAS[tag]);

  const idea =
    (primary ? IDEAS[primary] : null) ??
    (mateTag
      ? 'Every move is a check or a mating threat. Do not give the king a free square — shrink its box one rank at a time.'
      : null) ??
    concept ??
    'Find the move that improves the position most; in an endgame that is usually the king or the pawn, not the piece.';

  return {
    topic: labels.length > 0 ? labels.join(' · ') : 'Endgame technique',
    idea,
    line: replay.line,
    moves: replay.moves,
  };
}
