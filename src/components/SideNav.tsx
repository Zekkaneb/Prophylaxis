import { memo, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import AccountMenu from './AccountMenu';
import ErrorBoundary from './ErrorBoundary';
import { syncConfigured } from '../sync/client.ts';
import { friendUserId } from '../sync/friends.ts';
import { useFriends } from '../sync/useFriends.ts';
import { useSync } from '../sync/useSync.ts';
import { useLobbyPresence } from '../play/lobbyPresence.ts';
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
  | 'rankings'
  | 'saved'
  | 'rating';

interface TabDef {
  id: TabId;
  label: string;
  href: string;
  /** One glyph per room: the whole label when the rail is collapsed. */
  glyph: string;
}

interface GroupDef {
  label: string;
  glyph: string;
  /** Rooms behind the flyout, in reading order. */
  items: TabDef[];
}

/* Five destinations: the two rooms used daily, the two families that each hold
   several rooms, and the table. Grouped rooms stay one level deep — a flyout is
   a menu, not a second navigation tree. */
const DASHBOARD: TabDef = {
  id: 'dashboard',
  label: 'Dashboard',
  href: '#/dashboard',
  glyph: '▦',
};
const PLAY: TabDef = { id: 'play', label: 'Play', href: '#/play', glyph: '♟' };
const RANKINGS: TabDef = {
  id: 'rankings',
  label: 'Rankings',
  href: '#/rankings',
  glyph: '♛',
};

const TRAIN: GroupDef = {
  label: 'Train',
  glyph: '♞',
  items: [
    { id: 'courses', label: 'Courses', href: '#/courses', glyph: '♜' },
    { id: 'endgames', label: 'Endgames', href: '#/endgames', glyph: '♚' },
    { id: 'puzzles', label: 'Puzzles', href: '#/puzzles', glyph: '✧' },
    { id: 'rating', label: 'Rating calculator', href: '#/rating', glyph: '±' },
  ],
};

const ANALYZE: GroupDef = {
  label: 'Analyze',
  glyph: '⌕',
  items: [
    { id: 'review', label: 'Game Review', href: '#/review', glyph: '⌕' },
    { id: 'analysis', label: 'Board Analysis', href: '#/analysis', glyph: '⌗' },
    { id: 'saved', label: 'Saved Games', href: '#/saved', glyph: '▤' },
  ],
};

/** Remembers whether the rail was left open or folded to icons. */
const COLLAPSE_KEY = 'chess-trainer.sidebar.v1';

/** Below this width the bar always shows the room names (see `mobile.css`). */
const PHONE_QUERY = '(max-width: 640px)';

/** The palette answers to ⌘K on a Mac and Ctrl+K everywhere else. */
const SHORTCUT = /Mac|iPhone|iPad/.test(navigator.platform ?? '') ? '⌘K' : 'Ctrl K';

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
  /** Opens the search palette (the rail no longer holds a text field). */
  onSearch: () => void;
  onNavigate: (tab: TabId) => void;
  onSettings: () => void;
  /** Opens this device's own player profile card. */
  onOpenProfile: () => void;
  /** Opens the playing room on the friends list. */
  onFriends: () => void;
  onToggleSound: () => void;
}

/** Plain clicks stay in-app; modified clicks keep the browser's own behaviour. */
function isPlainClick(event: MouseEvent): boolean {
  return !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
}

/* ------------------------------- rail icons ------------------------------- */

/* Line art in `currentColor`, so the utilities take the rail's ink and hover
   colour instead of standing out as coloured emoji. */
const ICON_PROPS = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
  focusable: false,
};

function FriendsIcon() {
  return (
    <svg {...ICON_PROPS}>
      <circle cx="9" cy="8.2" r="3.1" />
      <path d="M3.6 19c.5-3 2.7-4.9 5.4-4.9s4.9 1.9 5.4 4.9" />
      <path d="M16.1 5.6a3 3 0 0 1 0 5.6" />
      <path d="M17.8 14.6c1.6.7 2.6 2.2 2.9 4.4" />
    </svg>
  );
}

function SoundIcon({ muted }: { muted: boolean }) {
  return (
    <svg {...ICON_PROPS}>
      <path d="M4 9.6h3.1L11.5 6v12L7.1 14.4H4z" />
      {muted ? (
        <path d="M15.2 9.6l4.4 4.4M19.6 9.6l-4.4 4.4" />
      ) : (
        <>
          <path d="M15 9.2a4 4 0 0 1 0 5.6" />
          <path d="M17.8 7.1a7.4 7.4 0 0 1 0 9.8" />
        </>
      )}
    </svg>
  );
}

function SettingsIcon() {
  return (
    <svg {...ICON_PROPS}>
      {/* A cog, not spokes: six radial dashes read as a brightness control. */}
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.08a2 2 0 0 1 1 1.74v.5a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function NavLink({
  entry,
  tab,
  collapsed,
  onNavigate,
}: {
  entry: TabDef;
  tab: TabId;
  collapsed: boolean;
  onNavigate: (tab: TabId) => void;
}) {
  const current = tab === entry.id;
  return (
    <a
      className={`nav-item${current ? ' active' : ''}`}
      href={entry.href}
      aria-current={current ? 'page' : undefined}
      aria-label={collapsed ? entry.label : undefined}
      title={collapsed ? entry.label : undefined}
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        if (!current) onNavigate(entry.id);
      }}
    >
      <span aria-hidden="true">{entry.glyph}</span>
      {collapsed ? null : <em>{entry.label}</em>}
    </a>
  );
}

/**
 * A room family: the trigger opens a flyout with its rooms.
 *
 * Hover and keyboard focus open it on a mouse, a tap toggles it on a touch
 * screen (where a stuck `:hover` would leave the panel open). The active child
 * tints the trigger, so the rail still answers "where am I" while folded.
 */
function NavGroup({
  group,
  tab,
  collapsed,
  onNavigate,
}: {
  group: GroupDef;
  tab: TabId;
  collapsed: boolean;
  onNavigate: (tab: TabId) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const current = group.items.some((entry) => entry.id === tab);

  /* Escape and a click anywhere else close the panel it opened. */
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (event.target instanceof Node && box.current?.contains(event.target)) return;
      setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div className={`nav-group${open ? ' is-open' : ''}`} ref={box}>
      <button
        type="button"
        /* Only the page's own row glows: opening a menu is not a selection. */
        className={`nav-item nav-group__trigger${current ? ' active' : ''}`}
        aria-expanded={open}
        aria-label={collapsed ? group.label : undefined}
        title={collapsed ? group.label : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span aria-hidden="true">{group.glyph}</span>
        {collapsed ? null : (
          <>
            <em>{group.label}</em>
            <span className="nav-group__caret" aria-hidden="true">
              ›
            </span>
          </>
        )}
      </button>

      <div className="nav-flyout" aria-label={group.label}>
        {collapsed ? (
          <p className="nav-flyout__label" aria-hidden="true">
            {group.label}
          </p>
        ) : null}
        {group.items.map((entry) => (
          <a
            key={entry.id}
            className={`nav-flyout__item${tab === entry.id ? ' is-current' : ''}`}
            href={entry.href}
            aria-current={tab === entry.id ? 'page' : undefined}
            onClick={(event) => {
              if (!isPlainClick(event)) return;
              event.preventDefault();
              setOpen(false);
              if (tab !== entry.id) onNavigate(entry.id);
            }}
          >
            <span aria-hidden="true">{entry.glyph}</span>
            <em>{entry.label}</em>
          </a>
        ))}
      </div>
    </div>
  );
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return `${parts[0]?.[0] ?? '?'}${parts[1]?.[0] ?? ''}`.toUpperCase();
}

/**
 * Who of your friends is in the app right now, directly under the rail's rooms.
 *
 * Presence is the same lobby channel the online counter and the friends page
 * read, so "online" means the app is open, not "was seen recently". The block
 * only exists for a signed-in player: without an account there is no list to
 * be absent from.
 */
function FriendsOnline({ collapsed, onFriends }: { collapsed: boolean; onFriends: () => void }) {
  const { email } = useSync();
  /* No account, no list: the block (and its lobby subscription) stays away. */
  if (collapsed || !email) return null;
  return <FriendsPanel onFriends={onFriends} />;
}

function FriendsPanel({ onFriends }: { onFriends: () => void }) {
  const online = useLobbyPresence();
  const { lists, profiles } = useFriends(syncConfigured);

  const friends = useMemo(() => {
    if (!lists) return [];
    return lists.friends
      .map((row) => {
        const id = friendUserId(row, lists.me);
        return {
          id,
          name: profiles.get(id)?.display_name ?? 'Player',
          here: online.onlineIds.has(id),
        };
      })
      .filter((entry) => entry.here)
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [lists, online.onlineIds, profiles]);

  /* The backend can still be missing on a signed-in account. */
  if (!lists) return null;

  return (
    <section className="sidenav__friends" aria-label="Friends online">
      <p className="sidenav__friends-head">
        Friends online
        <span>{friends.length}</span>
      </p>

      {friends.length === 0 ? (
        <p className="sidenav__friends-empty">Nobody around right now</p>
      ) : (
        <ul className="sidenav__friends-list">
          {friends.map((friend) => (
            <li key={friend.id}>
              <button
                type="button"
                className="sidenav__friend"
                title={`Play ${friend.name}`}
                onClick={onFriends}
              >
                <span className="sidenav__friend-face" aria-hidden="true">
                  {initialsOf(friend.name)}
                </span>
                <em>{friend.name}</em>
                <span className="sidenav__friend-dot" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * The app's only navigation: a left rail that folds down to its icons.
 *
 * Five destinations at the top, an open spacer, then a compact footer — search,
 * the player card and three utilities — so the board rooms get the full window
 * height instead of losing a strip to a horizontal bar.
 */
function SideNavComponent({
  tab,
  soundOn,
  onSearch,
  onNavigate,
  onSettings,
  onOpenProfile,
  onFriends,
  onToggleSound,
}: SideNavProps) {
  const [collapsed, setCollapsed] = useState(readCollapsed);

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
            if (!isPlainClick(event)) return;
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

        {/* A phone has no room for the footer's actions: settings moves up
            here. Hidden above 640px. */}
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
        <NavLink entry={DASHBOARD} tab={tab} collapsed={collapsed} onNavigate={onNavigate} />
        <NavLink entry={PLAY} tab={tab} collapsed={collapsed} onNavigate={onNavigate} />
        <NavGroup group={TRAIN} tab={tab} collapsed={collapsed} onNavigate={onNavigate} />
        <NavGroup group={ANALYZE} tab={tab} collapsed={collapsed} onNavigate={onNavigate} />
        <NavLink entry={RANKINGS} tab={tab} collapsed={collapsed} onNavigate={onNavigate} />
      </nav>

      <FriendsOnline collapsed={collapsed} onFriends={onFriends} />

      {/* The middle of the rail stays empty on purpose: five rows at the top
          and a compact footer at the bottom read as one calm column. */}
      <div className="sidenav__spacer" />

      {/* Tier one of the footer. A row, not a field: it opens the palette. */}
      <div className="sidenav__search">
        <button
          type="button"
          className="sidenav__search-trigger"
          aria-label="Search courses and lines"
          title={`Search courses and lines (${SHORTCUT})`}
          onClick={onSearch}
        >
          <span aria-hidden="true">⌕</span>
          {collapsed ? null : (
            <>
              <em>Search</em>
              <kbd>{SHORTCUT}</kbd>
            </>
          )}
        </button>
      </div>

      <div className="sidebar-bottom">
        {/* Tier two: who is using this device, and the way into the account. */}
        <div className="sidenav__profile">
          <ErrorBoundary label="Account">
            <AccountMenu
              variant="rail"
              collapsed={collapsed}
              onOpenProfile={onOpenProfile}
            />
          </ErrorBoundary>
        </div>

        {/* Tier three: three evenly spaced utilities, one row. */}
        <div className="sidenav__utilities" role="group" aria-label="Quick actions">
          <button
            type="button"
            className="sidenav__util"
            aria-label="Friends"
            title="Friends"
            onClick={onFriends}
          >
            <FriendsIcon />
          </button>
          <button
            type="button"
            className="sidenav__util"
            aria-pressed={soundOn}
            aria-label={soundOn ? 'Mute sounds' : 'Unmute sounds'}
            title={soundOn ? 'Mute sounds' : 'Unmute sounds'}
            onClick={onToggleSound}
          >
            <SoundIcon muted={!soundOn} />
          </button>
          <button
            type="button"
            className="sidenav__util"
            aria-label="Settings"
            title="Settings"
            onClick={onSettings}
          >
            <SettingsIcon />
          </button>
        </div>
      </div>
    </aside>
  );
}

export default memo(SideNavComponent);
