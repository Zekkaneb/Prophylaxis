import { useCallback, useEffect, useRef, useState } from 'react';
import './WhatsNew.css';

/**
 * The update note.
 *
 * It opens on every visit until the reader says "Don't show this again" — the
 * note is short enough to be worth re-reading, and it is the only place a
 * database migration is explained. "Got it" closes it for this visit only, and
 * only after ten seconds, so the one paragraph about saving data is actually
 * read rather than clicked past.
 */

const HIDE_KEY = 'chess-trainer.whatsnew.hidden.v1';
const READ_SECONDS = 10;

interface Section {
  title: string;
  body: React.ReactNode;
}

const SECTIONS: Section[] = [
  {
    title: 'Themes',
    body: (
      <>
        Obsidian is true black for OLED night sessions and Sepia is warm parchment for long
        reading, both alongside Slate and Paper. Nine new accents join them — 18 in total.
      </>
    ),
  },
  {
    title: 'New courses',
    body: (
      <>
        Eight studies added: King&rsquo;s Indian Defence, R&eacute;ti Opening, Dutch Defence,
        Scandinavian Defence, Petrov&rsquo;s Defence, Trompowsky Attack, Nimzo-Larsen Attack
        and the King&rsquo;s Indian Attack — 25 courses in the library.
      </>
    ),
  },
  {
    title: 'Streaks',
    body: (
      <>
        Any finished work now keeps the flame alive: a puzzle cycle, a game, a review, an
        analysis session, an endgame module or a drilled line.
      </>
    ),
  },
  {
    title: 'Saved data',
    body: (
      <>
        The local database is on schema v15 with a new activity log for the streak. The change
        is additive — nothing is deleted, everything converts in place. If a save ever fails,
        export a backup from Settings &rarr; Export before reloading, and close any tab still
        running the previous version: an older build cannot open the upgraded database.
      </>
    ),
  },
  {
    title: 'Also',
    body: (
      <>
        Premoves now wear your accent instead of a fixed red, board size controls sit outside
        the board with a lock for the drag handle, wrong puzzle answers have a sound that is
        actually audible, and the Play room has a global leaderboard.
      </>
    ),
  },
];

function isHidden(): boolean {
  try {
    return localStorage.getItem(HIDE_KEY) === '1';
  } catch {
    /* Storage blocked: showing it each load is worse than once per session. */
    return false;
  }
}

export default function WhatsNew() {
  const [open, setOpen] = useState(() => !isHidden());
  const [seconds, setSeconds] = useState(READ_SECONDS);
  const dialogRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => setOpen(false), []);

  const hideForGood = useCallback(() => {
    try {
      localStorage.setItem(HIDE_KEY, '1');
    } catch {
      /* the note still closes for this visit */
    }
    setOpen(false);
  }, []);

  /* One tick a second, only while the note is up. */
  useEffect(() => {
    if (!open || seconds <= 0) return;
    const timer = window.setTimeout(() => setSeconds((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [open, seconds]);

  useEffect(() => {
    if (!open) return;
    /* Focus the dialog itself, not a button: a stray Enter on a focused
       button would dismiss the note before it has been read. */
    dialogRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  if (!open) return null;

  return (
    <div className="whats-new__scrim" role="presentation">
      <div
        className="whats-new"
        role="dialog"
        aria-modal="true"
        aria-labelledby="whats-new-title"
        tabIndex={-1}
        ref={dialogRef}
      >
        <header className="whats-new__head">
          <p className="eyebrow">Update</p>
          <h2 id="whats-new-title">
            What&rsquo;s <em>new.</em>
          </h2>
        </header>

        <div className="whats-new__body">
          {SECTIONS.map((section) => (
            <section className="whats-new__item" key={section.title}>
              <h3>{section.title}</h3>
              <p>{section.body}</p>
            </section>
          ))}
        </div>

        <footer className="whats-new__foot">
          <button type="button" className="whats-new__hide" onClick={hideForGood}>
            Don&rsquo;t show this again
          </button>
          <button
            type="button"
            className="whats-new__close"
            onClick={close}
            disabled={seconds > 0}
            aria-live="polite"
          >
            {seconds > 0 ? `Got it (${seconds})` : 'Got it'}
          </button>
        </footer>
      </div>
    </div>
  );
}
