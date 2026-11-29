import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { listPlayedGames } from '../../play/gameStore';
import { profileFromRecord } from '../../play/opponents.ts';
import { LoadingPanel } from '../Progress';
import {
  addGameToFile,
  createGameFile,
  deleteGameFile,
  downloadFilePgn,
  fileGames,
  listGameFiles,
  removeGameFromFile,
  type GameFile,
} from '../../play/savedGames.ts';
import { formatDateTime } from '../../play/timeControls.ts';
import { gameOutcome, resultReasonLabel, type PlayedGameRecord } from '../../play/types.ts';

/**
 * Event files: a shelf of named collections of finished games.
 *
 * The archive (`HistoryView`) is chronological — every game in the order it was
 * played. An event is not chronological: it is "the club championship", "the
 * match against Sam", "the tournament I want to go through on Sunday". A file
 * is that shelf: it names the event and lists the games filed under it, while
 * the game rows themselves stay in `played_games` and remain visible in the
 * archive.
 *
 * Adding games happens here rather than in the archive so that filing a game is
 * one screen: pick a file, then pick from the recent games that are not in it.
 */

export interface SavedGamesViewProps {
  /** Opens a filed game in the local replay view. */
  onOpenGame: (gameId: string) => void;
  /** Sends a filed game to the Review tab for analysis. */
  onReviewGame?: (gameId: string) => void;
}

/** The name a row shows for a game: the pairing in a bot match, else opponent. */
function gameTitle(game: PlayedGameRecord): string {
  if (game.mode === 'bot-vs-bot') {
    return `${game.white_name ?? 'White'} vs ${game.black_name ?? 'Black'}`;
  }
  return profileFromRecord(game).name;
}

function gameScore(game: PlayedGameRecord): string {
  return game.mode === 'bot-vs-bot' ? game.result : gameOutcome(game).score;
}

/** How many recent games the "add" list offers at once. */
const ADD_LIMIT = 8;

export function SavedGamesView({ onOpenGame, onReviewGame }: SavedGamesViewProps) {
  const [files, setFiles] = useState<GameFile[]>([]);
  const [games, setGames] = useState<PlayedGameRecord[]>([]);
  const [members, setMembers] = useState<Record<string, PlayedGameRecord[]>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [rows, history] = await Promise.all([listGameFiles(), listPlayedGames(300)]);
      const withMembers = await Promise.all(
        rows.map(async (file) => [file.file_id, await fileGames(file)] as const),
      );
      setFiles(rows);
      setGames(history);
      setMembers(Object.fromEntries(withMembers));
    } catch {
      setError('Saved games could not be read from local storage.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** Re-read one file after a change, without a full reload of the shelf. */
  const refreshFile = useCallback(async (file: GameFile) => {
    setFiles((current) => current.map((row) => (row.file_id === file.file_id ? file : row)));
    const rows = await fileGames(file);
    setMembers((current) => ({ ...current, [file.file_id]: rows }));
  }, []);

  async function submitNewFile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) return;
    try {
      const file = await createGameFile({ name, note });
      setName('');
      setNote('');
      setCreating(false);
      setFiles((current) => [file, ...current]);
      setMembers((current) => ({ ...current, [file.file_id]: [] }));
      setOpenId(file.file_id);
    } catch {
      setError('That file could not be created.');
    }
  }

  async function addGame(file: GameFile, gameId: string) {
    try {
      const updated = await addGameToFile(file.file_id, gameId);
      if (updated) await refreshFile(updated);
    } catch {
      setError('That game could not be filed.');
    }
  }

  async function removeGame(file: GameFile, gameId: string) {
    try {
      const updated = await removeGameFromFile(file.file_id, gameId);
      if (updated) await refreshFile(updated);
    } catch {
      setError('That game could not be removed from the file.');
    }
  }

  async function removeFile(file: GameFile) {
    setConfirmId(null);
    try {
      await deleteGameFile(file.file_id);
      setFiles((current) => current.filter((row) => row.file_id !== file.file_id));
      setMembers((current) => {
        const next = { ...current };
        delete next[file.file_id];
        return next;
      });
      if (openId === file.file_id) setOpenId(null);
    } catch {
      setError('That file could not be deleted.');
    }
  }

  /* The games a file can still take: everything in the archive it does not
     already list, newest first. */
  const addable = useMemo(() => {
    const filed = new Set(files.flatMap((file) => file.game_ids));
    return games.filter((game) => !filed.has(game.game_id));
  }, [files, games]);

  return (
    <section className="saved-games" aria-labelledby="saved-games-title">
      <div className="saved-games__head">
        <div>
          <p className="play-eyebrow">Collections</p>
          <h2 id="saved-games-title">Saved Games</h2>
        </div>
        <div className="saved-games__head-actions">
          <span className="play-history__count">
            {files.length} {files.length === 1 ? 'file' : 'files'}
          </span>
          <button
            type="button"
            className="primary-btn"
            onClick={() => setCreating((value) => !value)}
            aria-expanded={creating}
          >
            {creating ? 'Cancel' : 'New file'}
          </button>
        </div>
      </div>

      <p className="saved-games__intro">
        A file is one event — a tournament, a match, a club night. Name it, then file
        finished games under it. Games stay in your history; a file just collects them.
      </p>

      {creating ? (
        <form className="saved-games__form" onSubmit={(event) => void submitNewFile(event)}>
          <label className="account-field">
            <span>Event name</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Club Championship 2026"
              maxLength={60}
              autoFocus
            />
          </label>
          <label className="account-field">
            <span>Note (optional)</span>
            <input
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Round 3 · Tuesday club night"
              maxLength={120}
            />
          </label>
          <button type="submit" className="primary-btn" disabled={!name.trim()}>
            Create file
          </button>
        </form>
      ) : null}

      {error ? (
        <div className="play-error" role="alert">
          {error}
          <button type="button" onClick={() => void load()}>
            Try again
          </button>
        </div>
      ) : null}

      {loading ? (
        <LoadingPanel compact title="Reading your game files" />
      ) : files.length === 0 ? (
        <div className="play-history__empty">
          <span className="play-history__empty-mark" aria-hidden="true">
            ♜
          </span>
          <p className="play-eyebrow">No files yet</p>
          <h3>Give an event its own folder</h3>
          <p>Create a file, then file the games you played in it. Export the whole set as one PGN.</p>
          <button type="button" className="primary-btn" onClick={() => setCreating(true)}>
            Create your first file
          </button>
        </div>
      ) : (
        <ul className="saved-games__files">
          {files.map((file) => {
            const filed = members[file.file_id] ?? [];
            const open = openId === file.file_id;
            const confirming = confirmId === file.file_id;
            return (
              <li key={file.file_id} className={`saved-file${open ? ' is-open' : ''}`}>
                <div className="saved-file__head">
                  <button
                    type="button"
                    className="saved-file__toggle"
                    onClick={() => setOpenId(open ? null : file.file_id)}
                    aria-expanded={open}
                  >
                    <span className="saved-file__name">{file.name}</span>
                    <span className="saved-file__meta">
                      {filed.length} {filed.length === 1 ? 'game' : 'games'} ·{' '}
                      {formatDateTime(file.created_at)}
                      {file.note ? ` · ${file.note}` : ''}
                    </span>
                  </button>
                  <div className="saved-file__actions">
                    <button
                      type="button"
                      className="play-history__action"
                      onClick={() => downloadFilePgn(file, filed)}
                      disabled={filed.length === 0}
                      title="Download every game in this file as one PGN"
                    >
                      Export PGN
                    </button>
                    {confirming ? (
                      <>
                        <button
                          type="button"
                          className="play-history__action is-danger"
                          onClick={() => void removeFile(file)}
                        >
                          Confirm delete
                        </button>
                        <button
                          type="button"
                          className="play-history__action"
                          onClick={() => setConfirmId(null)}
                        >
                          Keep
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="play-history__action is-danger"
                        onClick={() => setConfirmId(file.file_id)}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </div>

                {open ? (
                  <div className="saved-file__body">
                    {filed.length === 0 ? (
                      <p className="saved-file__empty">
                        Nothing filed yet — add a game from the list below.
                      </p>
                    ) : (
                      <ul className="saved-file__games">
                        {filed.map((game) => (
                          <li key={game.game_id} className="saved-game">
                            <span className="saved-game__title">{gameTitle(game)}</span>
                            <span className="saved-game__meta">
                              {gameScore(game)} · {resultReasonLabel(game.reason)} ·{' '}
                              {formatDateTime(game.ended_at)}
                            </span>
                            <span className="saved-game__actions">
                              <button
                                type="button"
                                className="play-history__action"
                                onClick={() => onOpenGame(game.game_id)}
                              >
                                Look at the game
                              </button>
                              {onReviewGame ? (
                                <button
                                  type="button"
                                  className="play-history__action"
                                  onClick={() => onReviewGame(game.game_id)}
                                >
                                  Send to Game Review
                                </button>
                              ) : null}
                              <button
                                type="button"
                                className="play-history__action is-danger"
                                onClick={() => void removeGame(file, game.game_id)}
                              >
                                Remove
                              </button>
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}

                    <div className="saved-file__add">
                      <p className="play-eyebrow">Add a game</p>
                      {addable.length === 0 ? (
                        <p className="saved-file__empty">
                          {games.length === 0
                            ? 'No finished games in your history yet — play one first.'
                            : 'Every game in your history is already in a file.'}
                        </p>
                      ) : (
                        <ul className="saved-add">
                          {addable.slice(0, ADD_LIMIT).map((game) => (
                            <li key={game.game_id} className="saved-add__row">
                              <span className="saved-add__title">{gameTitle(game)}</span>
                              <span className="saved-add__meta">
                                {gameScore(game)} · {formatDateTime(game.ended_at)}
                              </span>
                              <button
                                type="button"
                                className="play-time"
                                onClick={() => void addGame(file, game.game_id)}
                              >
                                + Add
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                      {addable.length > ADD_LIMIT ? (
                        <p className="saved-file__empty">
                          Showing the {ADD_LIMIT} most recent · {addable.length - ADD_LIMIT} more in
                          Game History.
                        </p>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export default SavedGamesView;
