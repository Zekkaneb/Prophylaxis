import { useCallback, useEffect, useRef, useState } from 'react';
import SideNav, { type TabId } from './components/SideNav';
import Dashboard from './components/Dashboard';
import CourseLibrary from './components/CourseLibrary';
import StudyView, { type StudyMode } from './components/StudyView';
import CourseOverview from './components/CourseOverview';
import Drill from './components/Drill';
import PlayPage from './components/PlayPage';
import WoodpeckerTrainer from './components/WoodpeckerTrainer';
import Leaderboard from './components/Leaderboard';
import EndgamesPage from './components/EndgamesPage';
import GameReviewDashboard from './components/GameReviewDashboard';
import AnalysisPage from './components/AnalysisPage';
import RatingCalculator from './components/RatingCalculator';
import SettingsDrawer from './components/SettingsDrawer';
import PlayerCard from './components/PlayerCard';
import ChallengePill from './components/ChallengePill';
import WhatsNew from './components/WhatsNew';
import SearchPalette from './components/SearchPalette';
import { SavedGamesView } from './components/play/SavedGamesView';
import type { PlayRequest } from './components/play/PlaySection';
import { touchLastGame } from './play/pvpOnline';
import ErrorBoundary from './components/ErrorBoundary';
import { PersistentBoardProvider } from './board/PersistentBoard';
import { listCourses } from './courses/courseService';
import type { PgnCourseRecord } from './courses/types';
import { createBackup, downloadBackup, restoreBackup } from './services/backupService';
import { useAppearance } from './theme/ThemeProvider';
import './shell.css';

/* -------------------------------------------------------------------------- */
/*                                  Routing                                   */
/* -------------------------------------------------------------------------- */

interface Route {
  tab: TabId;
  /** Present on `#/courses/<id>`: the course open in the study view. */
  courseId: string | null;
}

/** Named in a feature's crash fallback, so the message says which room died. */
const ROOM_LABELS: Record<TabId, string> = {
  dashboard: 'Dashboard',
  courses: 'Courses',
  endgames: 'Endgames',
  drill: 'Drill',
  puzzles: 'Puzzles',
  rankings: 'Rankings',
  play: 'Play',
  review: 'Review',
  analysis: 'Analysis',
  saved: 'Saved Games',
  rating: 'Rating calculator',
};

const TAB_IDS: TabId[] = [
  'dashboard',
  'courses',
  'endgames',
  'drill',
  'play',
  'review',
  'analysis',
  'saved',
  'puzzles',
  'rating',
  'rankings',
];

/** Tabs that are a fixed-height board room: the window never scrolls there. */
const WORKBENCH_TABS: TabId[] = ['play', 'review', 'analysis', 'puzzles'];

/**
 * Old links keep working: the tools hub and the retired How To / Classroom
 * tabs fold into the five current destinations.
 */
const LEGACY_HASHES: Record<string, string> = {
  '#/how-to': '#/dashboard',
  '#/classroom': '#/courses',
  '#/tools/repertoire': '#/courses',
  '#/tools/woodpecker': '#/puzzles',
  '#/tools/review': '#/review',
  '#/openings': '#/courses',
  '#/woodpecker': '#/puzzles',
  '#/review': '#/review',
  '#/tools/analysis': '#/analysis',
};

function parseRoute(hash: string): Route {
  const raw = LEGACY_HASHES[hash] ?? hash;
  const parts = raw
    .replace(/^#\/?/, '')
    .split('/')
    .filter(Boolean)
    .map((part) => decodeURIComponent(part));

  const tab = TAB_IDS.find((entry) => entry === parts[0]) ?? 'dashboard';
  const courseId = tab === 'courses' && parts[1] ? parts[1] : null;
  return { tab, courseId };
}

function hashFor(route: Route): string {
  if (route.tab === 'courses' && route.courseId) {
    return `#/courses/${encodeURIComponent(route.courseId)}`;
  }
  return `#/${route.tab}`;
}

/* -------------------------------------------------------------------------- */
/*                                    App                                     */
/* -------------------------------------------------------------------------- */

export default function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  const routeRef = useRef(route);

  const [course, setCourse] = useState<PgnCourseRecord | null>(null);
  /* Which pass a course opens in: reading, or straight into review. */
  const [studyMode, setStudyMode] = useState<StudyMode>('learn');
  /* Which chapter the board opens on; `null` shows the course overview. */
  const [studyChapter, setStudyChapter] = useState<number | null>(null);
  /* A side line chosen from the course page, opened with its chapter. */
  const [studySide, setStudySide] = useState<{ ply: number; alt: number } | null>(null);
  /* The rail's search row opens a palette; the library is no longer filtered
     by a text field in the navigation. */
  const [searchOpen, setSearchOpen] = useState(false);
  /* A finished game handed from Play to Review, analysed as soon as it opens. */
  const [reviewGameId, setReviewGameId] = useState<string | null>(null);
  /* A line handed from the sandbox to Review, analysed the same way. */
  const [reviewPgn, setReviewPgn] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /* This device's own profile card: the one behind every name, including yours. */
  const [profileOpen, setProfileOpen] = useState(false);
  const [busy, setBusy] = useState<'export' | 'import' | null>(null);
  /* A play view asked for from the rail (Friends). The nonce makes a repeat
     request distinct, so pressing it twice still lands on the list. */
  const [playRequest, setPlayRequest] = useState<PlayRequest | null>(null);
  const { soundOn, setSoundOn, fitBoard } = useAppearance();
  const [toast, setToast] = useState<{ message: string; tone: 'success' | 'error' } | null>(
    null,
  );

  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const notify = useCallback((message: string, tone: 'success' | 'error' = 'success') => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ message, tone });
    toastTimer.current = setTimeout(() => setToast(null), 4200);
  }, []);

  const go = useCallback((patch: Partial<Route>) => {
    const next: Route = { ...routeRef.current, ...patch };
    const hash = hashFor(next);
    if (window.location.hash !== hash) window.history.pushState(null, '', hash);
    routeRef.current = next;
    setRoute(next);
  }, []);

  /* A tab that is reloading is indistinguishable from one that is closing at
     the moment it fires, so the page before this one left its seat marked gone.
     Say it is here as soon as the app boots — wherever the reload landed — or
     the other seat's poll would settle a game this player is coming back to. */
  useEffect(() => {
    touchLastGame();
  }, []);

  useEffect(() => {
    routeRef.current = route;
  }, [route]);

  useEffect(() => {
    const sync = () => {
      const next = parseRoute(window.location.hash);
      routeRef.current = next;
      setRoute(next);
    };
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('popstate', sync);
    };
  }, []);

  /* Load the course referenced by `#/courses/<id>` (and drop stale ids). */
  useEffect(() => {
    if (route.tab !== 'courses' || !route.courseId) {
      setCourse(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const rows = await listCourses();
        if (cancelled) return;
        const found = rows.find((entry) => entry.course_id === route.courseId);
        if (found) setCourse(found);
        else go({ courseId: null });
      } catch (cause) {
        if (!cancelled) notify(`Could not open that course: ${(cause as Error).message}`, 'error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [go, notify, route.courseId, route.tab]);

  const handleExport = useCallback(async () => {
    setBusy('export');
    try {
      const payload = await createBackup();
      downloadBackup(payload);
      const total = Object.values(payload.tables).reduce(
        (sum, rows) => sum + (rows?.length ?? 0),
        0,
      );
      notify(`Exported ${total} records to a backup file.`);
    } catch (cause) {
      notify(`Export failed: ${(cause as Error).message}`, 'error');
    } finally {
      setBusy(null);
    }
  }, [notify]);

  const handleImport = useCallback(
    async (file: File) => {
      const confirmed = window.confirm(
        'Importing a backup replaces all locally stored reviews, puzzles, courses and drill history. Continue?',
      );
      if (!confirmed) {
        if (fileInput.current) fileInput.current.value = '';
        return;
      }
      setBusy('import');
      try {
        const summary = await restoreBackup(file);
        notify(`Restored ${summary.total} records from “${file.name}”.`);
      } catch (cause) {
        notify(`Import failed: ${(cause as Error).message}`, 'error');
      } finally {
        setBusy(null);
        if (fileInput.current) fileInput.current.value = '';
      }
    },
    [notify],
  );

  /* Stable handlers: the memoised pages only re-render when their data moves. */
  const navigateTab = useCallback((tab: TabId) => go({ tab, courseId: null }), [go]);
  /* Opening a course shows its page; only an explicit chapter opens the board. */
  const openCourse = useCallback(
    (courseId: string, mode: StudyMode = 'learn', chapterIndex: number | null = null) => {
      setStudyMode(mode);
      setStudyChapter(chapterIndex);
      setStudySide(null);
      go({ tab: 'courses', courseId });
    },
    [go],
  );
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const openProfile = useCallback(() => setProfileOpen(true), []);
  const closeProfile = useCallback(() => setProfileOpen(false), []);
  /* A game picked from the profile opens the reviewer, so the card gets out of
     the way instead of sitting over the board. */
  const reviewProfileGame = useCallback(
    (gameId: string) => {
      setProfileOpen(false);
      setReviewGameId(gameId);
      go({ tab: 'review', courseId: null });
    },
    [go],
  );
  const exitStudy = useCallback(() => go({ courseId: null }), [go]);
  const backToOverview = useCallback(() => {
    setStudyChapter(null);
    setStudySide(null);
  }, []);
  const startStudy = useCallback((mode: StudyMode, chapterIndex: number) => {
    setStudyMode(mode);
    setStudyChapter(chapterIndex);
    setStudySide(null);
  }, []);
  const startStudySide = useCallback(
    (chapterIndex: number, ply: number, alt: number) => {
      setStudyMode('learn');
      setStudyChapter(chapterIndex);
      setStudySide({ ply, alt });
    },
    [],
  );
  const openReview = useCallback(() => go({ tab: 'review', courseId: null }), [go]);
  const startGameReview = useCallback(
    (gameId: string) => {
      setReviewGameId(gameId);
      go({ tab: 'review', courseId: null });
    },
    [go],
  );
  const clearReviewGame = useCallback(() => setReviewGameId(null), []);
  const startPgnReview = useCallback(
    (pgn: string) => {
      setReviewGameId(null);
      setReviewPgn(pgn);
      go({ tab: 'review', courseId: null });
    },
    [go],
  );
  const clearReviewPgn = useCallback(() => setReviewPgn(null), []);
  const openDrill = useCallback(() => go({ tab: 'drill', courseId: null }), [go]);
  const openPuzzles = useCallback(() => go({ tab: 'puzzles', courseId: null }), [go]);
  const openEndgames = useCallback(() => go({ tab: 'endgames', courseId: null }), [go]);
  const openFriends = useCallback(() => {
    setPlayRequest((previous) => ({ view: 'friends', nonce: (previous?.nonce ?? 0) + 1 }));
    go({ tab: 'play', courseId: null });
  }, [go]);
  /* A challenge names its own room, so accepting it is one jump into that
     lobby as the challenged side, not a detour through the friend list. */
  const joinChallenge = useCallback(
    (challenge: { code: string; control: string }) => {
      setPlayRequest((previous) => ({
        view: 'pvp',
        nonce: (previous?.nonce ?? 0) + 1,
        pvp: {
          color: 'b',
          timeControlId: challenge.control,
          autoCreate: false,
          joinCode: challenge.code,
        },
      }));
      go({ tab: 'play', courseId: null });
    },
    [go],
  );
  const openSearch = useCallback(() => setSearchOpen(true), []);
  const closeSearch = useCallback(() => setSearchOpen(false), []);
  /* A hit opens the course page, or the named chapter straight onto the board. */
  const openSearchHit = useCallback(
    (courseId: string, chapterIndex: number | null) => {
      setSearchOpen(false);
      openCourse(courseId, 'learn', chapterIndex);
    },
    [openCourse],
  );
  const browseLibrary = useCallback(() => {
    setSearchOpen(false);
    go({ tab: 'courses', courseId: null });
  }, [go]);
  const handleToggleSound = useCallback(() => setSoundOn(!soundOn), [setSoundOn, soundOn]);
  const handleExportClick = useCallback(() => void handleExport(), [handleExport]);
  const handleImportClick = useCallback(() => fileInput.current?.click(), []);

  /* ⌘K / Ctrl+K is the palette's own door, from any room. */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      setSearchOpen((value) => !value);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /* Every room opens on a fitted board: the corner grip is the only manual
     adjustment left, so a stale size never follows the user into a new board. */
  useEffect(() => {
    fitBoard();
  }, [fitBoard, route.tab]);

  /* Leaving the course clears the chapter, so coming back opens its page. */
  useEffect(() => {
    if (!route.courseId) {
      setStudyChapter(null);
      setStudySide(null);
    }
  }, [route.courseId]);

  /* A board room holds the whole window; a document page scrolls inside it. */
  const locked =
    WORKBENCH_TABS.includes(route.tab) ||
    Boolean(route.tab === 'courses' && course && studyChapter !== null);

  return (
    <PersistentBoardProvider>
    <div className={`app-shell${locked ? ' app-shell--locked' : ''}`}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>

      <SideNav
        tab={route.tab}
        soundOn={soundOn}
        onSearch={openSearch}
        onNavigate={navigateTab}
        onSettings={openSettings}
        onOpenProfile={openProfile}
        onFriends={openFriends}
        onToggleSound={handleToggleSound}
      />

      <div className="app-shell__body">
      <main className="app-main" id="main" tabIndex={-1}>
        <div className="view">
          {/* One boundary per room. A parser, an engine report or a board view
              that throws stops this panel only; the rail, the account corner
              and every other room stay usable, and navigating away clears it
              because the key changes. */}
          <ErrorBoundary key={`${route.tab}:${route.courseId ?? ''}`} label={ROOM_LABELS[route.tab]}>
          {route.tab === 'dashboard' && (
            <Dashboard
              onNavigate={navigateTab}
              onOpenCourse={openCourse}
              onOpenDrill={openDrill}
              onOpenReview={openReview}
              onOpenPuzzles={openPuzzles}
              onOpenEndgames={openEndgames}
            />
          )}

          {route.tab === 'courses' &&
            (course ? (
              studyChapter === null ? (
                <CourseOverview
                  course={course}
                  onBack={exitStudy}
                  onStart={startStudy}
                  onStartSide={startStudySide}
                />
              ) : (
                <StudyView
                  key={`${course.course_id}:${studyChapter}:${
                    studySide ? `${studySide.ply}-${studySide.alt}` : 'main'
                  }`}
                  course={course}
                  initialMode={studyMode}
                  initialChapterIndex={studyChapter}
                  initialSideLine={studySide}
                  onExit={backToOverview}
                  onNotify={notify}
                  onOpenSettings={openSettings}
                  onOpenReview={openReview}
                />
              )
            ) : (
              <div className="page page--courses">
                <div className="page-heading">
                  <div>
                    <p className="eyebrow">Courses</p>
                    <h1>
                      Your repertoire <em>library.</em>
                    </h1>
                    <p className="subheading">
                      Start with the included courses, or import a PGN study — pick the
                      side you play and every line becomes something to read, test and
                      drill.
                    </p>
                  </div>
                </div>

                <CourseLibrary onStudy={openCourse} onNotify={notify} />
              </div>
            ))}

          {route.tab === 'endgames' && <EndgamesPage />}

          {route.tab === 'drill' && (
            <Drill onBrowseCourses={() => navigateTab('courses')} onNotify={notify} />
          )}

          {route.tab === 'play' && (
            <PlayPage onReviewGame={startGameReview} openView={playRequest} />
          )}

          {route.tab === 'review' && (
            <div className="page page--review">
              <div className="page-heading">
                <div>
                  <p className="eyebrow">Analysis</p>
                  <h1>
                    Review your <em>games.</em>
                  </h1>
                  <p className="subheading">
                    Stockfish runs in your browser — every move graded, no upload.
                  </p>
                </div>
              </div>
              <GameReviewDashboard
                initialGameId={reviewGameId}
                onInitialConsumed={clearReviewGame}
                initialPgn={reviewPgn}
                onInitialPgnConsumed={clearReviewPgn}
              />
            </div>
          )}

          {route.tab === 'analysis' && (
            <div className="page page--analysis">
              <div className="page-heading">
                <div>
                  <p className="eyebrow">Analysis</p>
                  <h1>
                    Explore the <em>position.</em>
                  </h1>
                  <p className="subheading">
                    A scratchpad board with a live engine — nothing is saved and no game is
                    touched.
                  </p>
                </div>
              </div>
              <AnalysisPage onSendToReview={startPgnReview} />
            </div>
          )}

          {route.tab === 'saved' && (
            <div className="page page--saved">
              <div className="page-heading">
                <div>
                  <p className="eyebrow">Analyze</p>
                  <h1>
                    Saved <em>games.</em>
                  </h1>
                  <p className="subheading">
                    Event files: name a tournament or a match, then file finished games
                    under it.
                  </p>
                </div>
              </div>
              <SavedGamesView onOpenGame={startGameReview} onReviewGame={startGameReview} />
            </div>
          )}

          {route.tab === 'puzzles' && (
            <div className="page page--puzzles">
              <div className="page-heading">
                <div>
                  <p className="eyebrow">Puzzles</p>
                  <h1>
                    Cycle the <em>same puzzles.</em>
                  </h1>
                  <p className="subheading">
                    One frozen set, replayed until the pattern is automatic — speed and
                    accuracy tell you when to move on.
                  </p>
                </div>
              </div>
              <WoodpeckerTrainer />
            </div>
          )}

          {route.tab === 'rating' && (
            <div className="page page--rating">
              <div className="page-heading">
                <div>
                  <p className="eyebrow">Toolkit</p>
                  <h1>
                    USCF <em>rating estimate.</em>
                  </h1>
                  <p className="subheading">
                    Enter your rating, add the rounds, and read the result under the
                    federation&apos;s provisional and standard formulas.
                  </p>
                </div>
              </div>
              <RatingCalculator />
            </div>
          )}

          {route.tab === 'rankings' && (
            <div className="page page--rankings">
              <div className="page-heading">
                <div>
                  <p className="eyebrow">Rankings</p>
                  <h1>
                    The global <em>board.</em>
                  </h1>
                  <p className="subheading">
                    Every published player, highest rating first. Your row is marked; the
                    rest is the field you are climbing.
                  </p>
                </div>
              </div>
              <Leaderboard />
            </div>
          )}
          </ErrorBoundary>
        </div>
      </main>

      {toast && (
        <div
          className={`app__toast ${toast.tone === 'error' ? 'is-error' : ''}`}
          role="status"
          aria-live="polite"
        >
          {toast.message}
        </div>
      )}
      </div>

      <ErrorBoundary label="Settings">
        <SettingsDrawer
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          onExport={handleExportClick}
          onImport={handleImportClick}
          dataBusy={busy}
        />
      </ErrorBoundary>

      {/* The knock and the release note both live outside the room boundary:
          a challenge arriving on a crashing tab is still worth seeing. */}
      {profileOpen ? (
        <PlayerCard
          self
          relation="self"
          online
          onClose={closeProfile}
          onReviewGame={reviewProfileGame}
        />
      ) : null}

      <ChallengePill onJoin={joinChallenge} />
      <SearchPalette
        open={searchOpen}
        onClose={closeSearch}
        onOpen={openSearchHit}
        onBrowse={browseLibrary}
      />
      <WhatsNew />

      <input
        ref={fileInput}
        type="file"
        accept="application/json,.json"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void handleImport(file);
        }}
      />
    </div>
    </PersistentBoardProvider>
  );
}
