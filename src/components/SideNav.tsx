import { memo, useEffect, useRef, useState } from 'react';
import AccountMenu from './AccountMenu';
import ErrorBoundary from './ErrorBoundary';
import './SideNav.css';

export type TabId =
  | 'dashboard'
  | 'courses'
  | 'endgames'
  | 'drill'
  | 'play'
  | 'review'
  | 'analysis'
  | 'puzzles'
  | 'rankings';

interface TabDef {
  id: TabId;
  label: string;
  href: string;
  /** One glyph per room: the whole label when the rail is collapsed. */
  glyph: string;
}

/**
 * Dashboard first, then the playing room, then the study rooms (courses and
 * endgames), then review and analysis. Drill is not a room of its own here: it
 * opens from the dashboard and from each course.
 */
const TABS: TabDef[] = [
  { id: 'dashboard', label: 'Dashboard', href: '#/dashboard', glyph: '▦' },
  { id: 'play', label: 'Play', href: '#/play', glyph: '♟' },
  { id: 'courses', label: 'Courses', href: '#/courses', glyph: '♜' },
  { id: 'endgames', label: 'Endgames', href: '#/endgames', glyph: '♚' },
  { id: 'puzzles', label: 'Puzzles', href: '#/puzzles', glyph: '✧' },
  { id: 'rankings', label: 'Rankings', href: '#/rankings', glyph: '♛' },
  { id: 'review', label: 'Review', href: '#/review', glyph: '⌕' },
  { id: 'analysis', label: 'Analysis', href: '#/analysis', glyph: '⌗' },
];

/** Typing is instant; the filter commit waits for a pause. */
const SEARCH_DEBOUNCE_MS = 140;

/** Remembers whether the rail was left open or folded to icons. */
const COLLAPSE_KEY = 'chess-trainer.sidebar.v1';

/** Below this width the bar always shows the room names (see `mobile.css`). */
const PHONE_QUERY = '(max-width: 640px)';

function isPhone(): boolean {
  return window.matchMedia(PHONE_QUERY).matches;
}

function readCollapsed(): boolean {
  /* A phone has no rail to reclaim: the labelled bar is the navigation. */
  if (isPhone()) return false;
  try {
    const stored = localStorage.getItem(COLLAPSE_KEY);
    if (stored) return stored === 'collapsed';
    /* First visit: a board room needs the width, so only a genuinely wide
       window starts with the labels showing. */
    return window.innerWidth < 1500;
  } catch {
    return false;
  }
}

export interface SideNavProps {
  tab: TabId;
  soundOn: boolean;
  /** The live search term, owned by the app so the library can clear it. */
  query: string;
  onQuery: (value: string) => void;
  onSearchSubmit: () => void;
  onNavigate: (tab: TabId) => void;
  onSettings: () => void;
  /** Opens the playing room on the friends list. */
  onFriends: () => void;
  onToggleSound: () => void;
}

/**
 * The app's only navigation: a left rail that folds down to its icons.
 *
 * Everything the top bar held lives here — rooms, search, board size, sound,
 * settings and the local data actions — so the board rooms get the full window
 * height instead of losing a strip to a horizontal bar. Memoised, and the
 * search field keeps its own state and debounces the commit upward, so
 * keystrokes never re-render the page underneath.
 */
function SideNavComponent({
  tab,
  soundOn,
  onQuery,
  onSearchSubmit,
  onNavigate,
  query,
  onSettings,
  onFriends,
  onToggleSound,
}: SideNavProps) {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [text, setText] = useState(query);
  const inputRef = useRef<HTMLInputElement>(null);
  const wantsSearchFocus = useRef(false);
  const lastSent = useRef(query);

  /* Commit the filter after a short pause; the field itself stays responsive. */
  useEffect(() => {
    if (text === lastSent.current) return;
    const timer = setTimeout(() => {
      lastSent.current = text;
      onQuery(text);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [onQuery, text]);

  /* The library can clear the search from its empty state; the field follows the
     query it does not own instead of keeping stale text. */
  useEffect(() => {
    if (query === lastSent.current) return;
    lastSent.current = query;
    setText(query);
  }, [query]);

  useEffect(() => {
    /* A phone never folds, so it must not overwrite the desktop preference. */
    if (isPhone()) return;
    try {
      localStorage.setItem(COLLAPSE_KEY, collapsed ? 'collapsed' : 'open');
    } catch {
      /* Private mode: the rail simply forgets its state between visits. */
    }
  }, [collapsed]);

  /* Narrowing the window into phone width opens the labels back up, so the
     rooms never collapse into unlabelled glyphs on a small screen. */
  useEffect(() => {
    const query = window.matchMedia(PHONE_QUERY);
    const sync = () => {
      if (query.matches) setCollapsed(false);
    };
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);

  /* The search button opens the rail and puts the caret in the field. */
  useEffect(() => {
    if (collapsed || !wantsSearchFocus.current) return;
    wantsSearchFocus.current = false;
    inputRef.current?.focus();
  }, [collapsed]);

  return (
    /* The rail's width drives the board's column, so the board layer is told to
       re-measure once the fold finishes and the board can re-centre. */
    <aside
      className={`sidenav${collapsed ? ' is-collapsed' : ''}`}
      aria-label="Primary"
      onTransitionEnd={(event) => {
        if (event.propertyName === 'width') window.dispatchEvent(new Event('resize'));
      }}
    >
      <div className="sidenav__top">
        <a
          className="brand"
          href="#/dashboard"
          aria-label="Prophylaxis — dashboard"
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            if (tab !== 'dashboard') onNavigate('dashboard');
          }}
        >
          <span className="brand-mark" aria-hidden="true">
            ♞
          </span>
          {collapsed ? null : (
            <span>
              Prophy<span className="brand-light">laxis</span>
            </span>
          )}
        </a>

        {/* A phone has no room for the footer's four actions: settings moves up
            here and the rest live in the settings sheet. Hidden above 640px. */}
        <button
          type="button"
          className="sidenav__compact-settings"
          aria-label="Settings"
          title="Settings"
          onClick={onSettings}
        >
          <span aria-hidden="true">⚙</span>
        </button>

        <button
          type="button"
          className="sidenav__toggle"
          aria-expanded={!collapsed}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          onClick={() => {
            setCollapsed((value) => !value);
            /* Width transitions can change where the slot sits without changing
               its size, which the slot observer alone cannot see. */
            window.setTimeout(() => window.dispatchEvent(new Event('resize')), 0);
          }}
        >
          <span aria-hidden="true">{collapsed ? '»' : '«'}</span>
        </button>
      </div>

      <nav className="main-nav" aria-label="Rooms">
        {TABS.map((entry) => (
          <a
            key={entry.id}
            className={`nav-item${tab === entry.id ? ' active' : ''}`}
            href={entry.href}
            aria-current={tab === entry.id ? 'page' : undefined}
            aria-label={collapsed ? entry.label : undefined}
            title={collapsed ? entry.label : undefined}
            onClick={(event) => {
              /* Let modified clicks open a new tab; plain clicks stay in-app. */
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              if (entry.id !== tab) onNavigate(entry.id);
            }}
          >
            <span aria-hidden="true">{entry.glyph}</span>
            {collapsed ? null : (
              <em>{entry.label}</em>
            )}
          </a>
        ))}
      </nav>

      <div className="sidenav__search">
        {collapsed ? (
          <button
            type="button"
            className="sidenav__search-btn"
            aria-label="Search courses and lines"
            title="Search"
            onClick={() => {
              wantsSearchFocus.current = true;
              setCollapsed(false);
            }}
          >
            <span aria-hidden="true">⌕</span>
          </button>
        ) : (
          <form
            role="search"
            onSubmit={(event) => {
              event.preventDefault();
              lastSent.current = text;
              onQuery(text);
              onSearchSubmit();
            }}
          >
            <span aria-hidden="true">⌕</span>
            <input
              ref={inputRef}
              type="search"
              name="course-search"
              value={text}
              placeholder="Search courses, lines…"
              aria-label="Search courses and lines"
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="search"
              /* Results refine while typing; Return jumps to the library. */
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setText('');
                  onQuery('');
                }
              }}
            />
            {text ? (
              <button
                type="button"
                className="sidenav__clear"
                aria-label="Clear search"
                title="Clear search"
                onClick={() => {
                  lastSent.current = '';
                  setText('');
                  onQuery('');
                  inputRef.current?.focus();
                }}
              >
                <span aria-hidden="true">✕</span>
              </button>
            ) : null}
          </form>
        )}
      </div>

      <div className="sidebar-bottom">
        <button
          type="button"
          className="nav-item sidenav__action"
          aria-pressed={soundOn}
          aria-label={soundOn ? 'Mute sounds' : 'Unmute sounds'}
          title={soundOn ? 'Mute sounds' : 'Unmute sounds'}
          onClick={onToggleSound}
        >
          <span aria-hidden="true">{soundOn ? '◉' : '◌'}</span>
          {collapsed ? null : <em>Sound {soundOn ? 'on' : 'off'}</em>}
        </button>

        <button
          type="button"
          className="nav-item sidenav__action"
          aria-label="Settings"
          title="Settings"
          onClick={onSettings}
        >
          <span aria-hidden="true">⚙</span>
          {collapsed ? null : <em>Settings</em>}
        </button>

        {/* The two data actions moved into the settings sheet; this slot is
            the friends list, which is navigation, not a utility. */}
        <button
          type="button"
          className="nav-item sidenav__action"
          aria-label="Friends"
          title="Friends"
          onClick={onFriends}
        >
          <span aria-hidden="true">⚭</span>
          {collapsed ? null : <em>Friends</em>}
        </button>

        {/* The account pill lives here now: the corner was a fixed overlay that
            floated over the board rooms, and the rail has a natural slot. */}
        <ErrorBoundary label="Account">
          <AccountMenu variant="rail" collapsed={collapsed} />
        </ErrorBoundary>
      </div>
    </aside>
  );
}

export default memo(SideNavComponent);
