import { db } from '../db.ts';
import { recordSyncedChange } from '../sync/outbox.ts';
import type { PlayedGameRecord } from './types.ts';

/**
 * Event files: named collections of finished games.
 *
 * A tournament, a match or a club night is not one game, so history alone
 * cannot hold it. A *file* names the event and lists the games filed under it;
 * the games themselves stay in `played_games`, so a game deleted from history
 * simply disappears from the file that mentioned it rather than lingering as a
 * dangling id.
 *
 * One row per file, with the member ids in the row: the sync pipeline pushes a
 * whole row, and a file is a small, coherent unit that a player edits in one
 * place. Two devices editing the same file at once resolve last-write-wins,
 * exactly like every other synced row.
 */

export interface GameFile {
  file_id: string;
  /** The event this file is for, e.g. `Club Championship 2026`. */
  name: string;
  /** Optional line under the name: venue, round, team — whatever helps. */
  note?: string;
  /** `played_games.game_id`, in the order they were filed. */
  game_ids: string[];
  created_at: number;
  updated_at: number;
}

export const FILE_NAME_MAX = 60;
export const FILE_NOTE_MAX = 120;

/** Collapses whitespace, trims, and caps the length. */
export function normaliseFileName(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, FILE_NAME_MAX);
}

export function normaliseFileNote(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, FILE_NOTE_MAX);
}

function newFileId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid ? `file-${uuid}` : `file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Newest first: a file you just made is the one you are about to fill. */
export async function listGameFiles(): Promise<GameFile[]> {
  return db.game_files.orderBy('created_at').reverse().toArray();
}

export async function getGameFile(fileId: string): Promise<GameFile | undefined> {
  return db.game_files.get(fileId);
}

export async function createGameFile(input: {
  name: string;
  note?: string;
}): Promise<GameFile> {
  const now = Date.now();
  const file: GameFile = {
    file_id: newFileId(),
    name: normaliseFileName(input.name) || 'Untitled event',
    ...(normaliseFileNote(input.note) ? { note: normaliseFileNote(input.note) } : {}),
    game_ids: [],
    created_at: now,
    updated_at: now,
  };
  await db.game_files.put(file);
  await recordSyncedChange('game_files', file.file_id, false);
  return file;
}

async function writeFile(file: GameFile, next: Partial<GameFile>): Promise<GameFile> {
  const updated: GameFile = {
    ...file,
    ...next,
    updated_at: Date.now(),
  };
  await db.game_files.put(updated);
  await recordSyncedChange('game_files', updated.file_id, false);
  return updated;
}

export async function renameGameFile(fileId: string, name: string, note?: string): Promise<GameFile | null> {
  const file = await db.game_files.get(fileId);
  if (!file) return null;
  const cleanNote = normaliseFileNote(note);
  const updated = await writeFile(file, {
    name: normaliseFileName(name) || file.name,
    note: cleanNote || undefined,
  });
  return updated;
}

export async function deleteGameFile(fileId: string): Promise<void> {
  await db.game_files.delete(fileId);
  await recordSyncedChange('game_files', fileId, true);
}

/**
 * Files one game. Filing the same game twice is a no-op rather than an error:
 * the button that did it should not make the player think something broke.
 */
export async function addGameToFile(fileId: string, gameId: string): Promise<GameFile | null> {
  const file = await db.game_files.get(fileId);
  if (!file) return null;
  if (file.game_ids.includes(gameId)) return file;
  return writeFile(file, { game_ids: [...file.game_ids, gameId] });
}

export async function removeGameFromFile(fileId: string, gameId: string): Promise<GameFile | null> {
  const file = await db.game_files.get(fileId);
  if (!file || !file.game_ids.includes(gameId)) return file ?? null;
  return writeFile(file, { game_ids: file.game_ids.filter((id) => id !== gameId) });
}

/** The game rows a file lists, newest first; missing ids are skipped. */
export async function fileGames(file: GameFile): Promise<PlayedGameRecord[]> {
  if (file.game_ids.length === 0) return [];
  const rows = await db.played_games.bulkGet(file.game_ids);
  const byId = new Map<string, PlayedGameRecord>();
  for (const row of rows) {
    if (row) byId.set(row.game_id, row);
  }
  return file.game_ids
    .map((id) => byId.get(id))
    .filter((row): row is PlayedGameRecord => Boolean(row))
    .sort((a, b) => b.ended_at - a.ended_at);
}

/** Every game in the file as one PGN, separated by a blank line. */
export function filePgn(games: PlayedGameRecord[]): string {
  return games.map((game) => game.pgn.trim()).join('\n\n');
}

/** Starts a download of the file's games, named after the event. */
export function downloadFilePgn(file: GameFile, games: PlayedGameRecord[]): void {
  if (games.length === 0) return;
  const blob = new Blob([`${filePgn(games)}\n`], { type: 'application/x-chess-pgn' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  const slug = file.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'event';
  anchor.href = url;
  anchor.download = `${slug}.pgn`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
