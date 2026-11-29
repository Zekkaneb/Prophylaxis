/**
 * SaveToFile — the one control for putting the game you are looking at into an
 * event file.
 *
 * A small popover rather than a dialog: pick one of the files, or name a new
 * event and it is created and filled in one step. The game itself is resolved
 * lazily, only when a file is chosen, so opening the menu never writes anything.
 */

import { useEffect, useRef, useState } from 'react';
import {
  addGameToFile,
  createGameFile,
  listGameFiles,
  type GameFile,
} from '../../play/savedGames.ts';
import './SaveToFile.css';

export interface SaveToFileProps {
  /** Produces the played-game id to file. May create the history row first. */
  resolveGameId: () => Promise<string>;
  label?: string;
  disabled?: boolean;
  /** Where the menu opens from, when the control sits at the bottom of a panel. */
  align?: 'left' | 'right';
}

export default function SaveToFile({
  resolveGameId,
  label = 'Save to file',
  disabled = false,
  align = 'left',
}: SaveToFileProps) {
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<GameFile[]>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  /* The list is read on open, so a file made in another room is offered here. */
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void listGameFiles()
      .then((rows) => {
        if (!cancelled) setFiles(rows);
      })
      .catch(() => {
        if (!cancelled) setFiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  /* Click away to close: a popover, not a modal. */
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const saveInto = async (fileId: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const gameId = await resolveGameId();
      const file = await addGameToFile(fileId, gameId);
      setMessage(file ? `Saved to ${file.name}.` : 'That file no longer exists.');
      setOpen(false);
    } catch (cause) {
      setMessage(`Could not save: ${(cause as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const createAndSave = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setMessage(null);
    try {
      const file = await createGameFile({ name });
      setName('');
      setFiles((current) => [file, ...current]);
      setBusy(false);
      await saveInto(file.file_id);
    } catch (cause) {
      setMessage(`Could not create the file: ${(cause as Error).message}`);
      setBusy(false);
    }
  };

  return (
    <div className="save-to-file" ref={rootRef}>
      <button
        type="button"
        className="button button--ghost button--small"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled || busy}
        onClick={() => {
          setMessage(null);
          setOpen((value) => !value);
        }}
        title={
          disabled
            ? 'Play a move first — there is nothing to file yet'
            : 'Put this game in an event file (Saved Games)'
        }
      >
        {label}
      </button>

      {open ? (
        <div
          className={`save-to-file__menu save-to-file__menu--${align}`}
          role="menu"
          aria-label="Saved game files"
        >
          {files.length === 0 ? (
            <p className="save-to-file__note">
              No files yet. Name the event below and this game goes straight in.
            </p>
          ) : (
            <ul className="save-to-file__list">
              {files.map((file) => (
                <li key={file.file_id}>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={busy}
                    onClick={() => void saveInto(file.file_id)}
                  >
                    <span className="save-to-file__name">{file.name}</span>
                    <span className="save-to-file__count">
                      {file.game_ids.length}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <form
            className="save-to-file__new"
            onSubmit={(event) => {
              event.preventDefault();
              void createAndSave();
            }}
          >
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="New event file"
              aria-label="New event file name"
              maxLength={60}
            />
            <button type="submit" disabled={busy || !name.trim()}>
              {busy ? '…' : 'Create'}
            </button>
          </form>
        </div>
      ) : null}

      {message ? (
        <p className="save-to-file__status" role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}
