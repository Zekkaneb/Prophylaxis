import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * The one clock control for the whole Play hub.
 *
 * Every pane used to draw its own grid of clock chips, so the same eight
 * controls looked different depending on which Vs. tab was open and the custom
 * clock was buried behind a separate "Custom" chip. This collapses the choice
 * into a single button that names the current clock, and reveals the full
 * catalogue — grouped Bullet / Blitz / Rapid / Classical — when opened.
 *
 * The groups are derived from the clocks themselves rather than from the
 * preset list, so a pane that offers a different set (PvP presets, untimed
 * rooms, a custom control) still lands in the right section.
 */

export interface ClockChoice {
  id: string;
  /** Printed on the option: "5+0", "Unlimited", "Custom". */
  label: string;
  seconds: number;
  increment: number;
  untimed?: boolean;
  /** Speed group, e.g. "Blitz"; the closed button prints it after the clock. */
  hint?: string;
  /** The custom control is edited in the panel rather than picked. */
  custom?: boolean;
}

const RECENT_KEY = 'prophylaxis.play.recent-clocks.v1';
const RECENT_MAX = 3;

const GROUPS: Array<{ id: string; label: string; match: (choice: ClockChoice) => boolean }> = [
  { id: 'bullet', label: 'Bullet', match: (choice) => !choice.untimed && !choice.custom && choice.seconds < 180 },
  {
    id: 'blitz',
    label: 'Blitz',
    match: (choice) => !choice.untimed && !choice.custom && choice.seconds >= 180 && choice.seconds < 600,
  },
  {
    id: 'rapid',
    label: 'Rapid',
    match: (choice) => !choice.untimed && !choice.custom && choice.seconds >= 600 && choice.seconds < 1800,
  },
  {
    id: 'classical',
    label: 'Classical',
    match: (choice) => !choice.untimed && !choice.custom && choice.seconds >= 1800,
  },
  { id: 'none', label: 'No clock', match: (choice) => Boolean(choice.untimed) },
];

function readRecent(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === 'string').slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}

function writeRecent(ids: string[]): void {
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(ids));
  } catch {
    /* Private mode: the list simply starts empty next time. */
  }
}

export function TimeControlMenu({
  value,
  summary,
  choices,
  onPick,
  stayOpenIds,
  children,
  ariaLabel = 'Time control',
}: {
  value: string;
  /** The closed button's own words: "5+0 · Blitz", "Unlimited". */
  summary: string;
  choices: ClockChoice[];
  onPick: (id: string) => void;
  /** Ids that keep the panel open when picked (the editable custom control). */
  stayOpenIds?: string[];
  /** Rendered at the end of the panel: the custom clock's fields. */
  children?: ReactNode;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [recent, setRecent] = useState<string[]>(() => readRecent());
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pick = (id: string) => {
    onPick(id);
    const next = [id, ...recent.filter((entry) => entry !== id)].slice(0, RECENT_MAX);
    setRecent(next);
    writeRecent(next);
    if (!stayOpenIds?.includes(id)) setOpen(false);
  };

  const recentChoices = recent
    .map((id) => choices.find((choice) => choice.id === id))
    .filter((choice): choice is ClockChoice => Boolean(choice))
    .slice(0, RECENT_MAX);

  const option = (choice: ClockChoice) => (
    <button
      key={choice.id}
      type="button"
      className={`tc-menu__option${choice.id === value ? ' is-selected' : ''}`}
      aria-pressed={choice.id === value}
      onClick={() => pick(choice.id)}
    >
      {choice.label}
    </button>
  );

  const group = (label: string, entries: ClockChoice[]) => (
    <section className="tc-menu__group" key={label}>
      <p className="tc-menu__label">{label}</p>
      <div className="tc-menu__grid">{entries.map(option)}</div>
    </section>
  );

  return (
    <div className="tc-menu" ref={root}>
      <button
        type="button"
        className="tc-menu__trigger"
        aria-expanded={open}
        aria-label={`${ariaLabel}: ${summary}`}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="tc-menu__clock" aria-hidden="true">
          ◷
        </span>
        <span className="tc-menu__summary">{summary}</span>
        <span className={`tc-menu__caret${open ? ' is-open' : ''}`} aria-hidden="true">
          ▾
        </span>
      </button>

      {open ? (
        <div className="tc-menu__panel" role="group" aria-label={ariaLabel}>
          {recentChoices.length > 0 ? group('Recent', recentChoices) : null}

          {GROUPS.map((speed) => {
            const entries = choices.filter(speed.match);
            return entries.length > 0 ? group(speed.label, entries) : null;
          })}

          {choices.some((choice) => choice.custom)
            ? group(
                'Custom',
                choices.filter((choice) => choice.custom),
              )
            : null}

          {children}
        </div>
      ) : null}
    </div>
  );
}

export default TimeControlMenu;
