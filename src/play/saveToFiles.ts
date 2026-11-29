/**
 * Turning a review or an analysis line into something a file can hold.
 *
 * A Saved Games file lists `played_games` ids, and both of these rooms can be
 * looking at a game that never went through the playing room: a PGN pasted into
 * Review, or a line built on the analysis board. Rather than teach the files a
 * second kind of member, the game is written to history first and the file then
 * points at it — which also means the same game can be reopened, reviewed and
 * exported like any other.
 */

import { Chess } from 'chess.js';
import { db, type SavedReview } from '../db.ts';
import { savePlayedGame } from './gameStore.ts';
import { STANDARD_START_FEN } from './pgn.ts';
import type { PlayedGameRecord, PlayResult } from './types.ts';

/** The PGN's own result tag, defaulting to a draw when it carries none. */
function resultFromPgn(pgn: string): PlayResult {
  const match = /^\s*\[Result\s+"([^"]*)"\]/m.exec(pgn);
  const value = match?.[1]?.trim();
  if (value === '1-0' || value === '0-1' || value === '1/2-1/2') return value;
  return '1/2-1/2';
}

/** Moves and final position of a PGN, or nothing when it cannot be replayed. */
function readPgn(pgn: string): { sans: string[]; fen: string; startFen: string } {
  const game = new Chess();
  try {
    game.loadPgn(pgn);
    return { sans: game.history(), fen: game.fen(), startFen: STANDARD_START_FEN };
  } catch {
    return { sans: [], fen: STANDARD_START_FEN, startFen: STANDARD_START_FEN };
  }
}

/**
 * The played-game id for a saved review, creating the history row the first
 * time a review is filed.
 *
 * Games that came from the playing room already have one, and it is used as-is
 * so the file points at the real record rather than a copy.
 */
export async function playedGameIdForReview(review: SavedReview): Promise<string> {
  const existing = await db.played_games.get(review.game_id);
  if (existing) return existing.game_id;

  const replay = readPgn(review.pgn);
  const endedAt = review.created_at || Date.now();
  const opponentElo =
    Number.parseInt(review.black_elo ?? '', 10) > 0
      ? Number.parseInt(review.black_elo ?? '', 10)
      : 1200;

  const record: PlayedGameRecord = {
    game_id: review.game_id,
    mode: 'human',
    opponent_id: 'review',
    opponent_name: review.black_player || 'Opponent',
    opponent_elo: opponentElo,
    opponent_kind: 'general',
    player_color: 'w',
    result: resultFromPgn(review.pgn),
    reason: 'agreement',
    pgn: review.pgn,
    sans: replay.sans,
    initial_seconds: 0,
    increment_seconds: 0,
    started_at: endedAt,
    ended_at: endedAt,
    duration_seconds: 0,
    final_fen: replay.fen,
    starting_fen: replay.startFen,
    board_orientation: 'white',
    time_control_id: 'Review',
  };

  await savePlayedGame(record);
  return record.game_id;
}

/**
 * Writes the line on the analysis board to history so it can be filed.
 *
 * The sandbox deliberately keeps no record of its own, so this is the player
 * explicitly choosing to keep one — a new row every time, named after the line.
 */
export async function saveAnalysisLine(input: {
  pgn: string;
  sans: string[];
  finalFen: string;
}): Promise<string> {
  const now = Date.now();
  const id = `analysis-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const record: PlayedGameRecord = {
    game_id: id,
    mode: 'human',
    opponent_id: 'analysis',
    opponent_name: 'Analysis line',
    opponent_elo: 0,
    opponent_kind: 'general',
    player_color: 'w',
    result: resultFromPgn(input.pgn),
    reason: 'agreement',
    pgn: input.pgn,
    sans: input.sans,
    initial_seconds: 0,
    increment_seconds: 0,
    started_at: now,
    ended_at: now,
    duration_seconds: 0,
    final_fen: input.finalFen || STANDARD_START_FEN,
    starting_fen: STANDARD_START_FEN,
    board_orientation: 'white',
    time_control_id: 'Analysis',
  };

  await savePlayedGame(record);
  return record.game_id;
}
