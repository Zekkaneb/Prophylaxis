import { useEffect, useState } from 'react';
import { useStockfish } from '../../engine/useStockfish';
import {
  PERSONALITY_OPPONENTS,
  opponentStage,
  profileFromRecord,
  type OpponentProfile,
} from '../../play/opponents.ts';
import { formatClock } from '../../play/timeControls.ts';
import type { ColorChoice } from '../../play/types.ts';
import { usePlayGame } from '../../play/usePlayGame';
import { useBotMatch } from '../../play/useBotMatch';
import { useLiveRooms, type LiveRoom } from '../../play/liveRooms.ts';
import { pvpTimeControlLabel } from '../../play/pvp.ts';
import type { PvpSession } from '../../play/pvpSession.ts';
import { BotMatchSetupView } from './BotMatchSetupView';
import { BotMatchView } from './BotMatchView';
import { CurrentGameView } from './CurrentGameView';
import { GameReviewView } from './GameReviewView';
import { FriendsView } from './FriendsView';
import { HistoryView } from './HistoryView';
import { NewGameView } from './NewGameView';
import { OpponentAvatar } from './OpponentAvatar';
import { PracticeSetupView, type PracticeStartOptions } from './PracticeSetupView';
import { PracticeFeedback, PracticeStrip } from './PracticePanel';
import { PvpSection } from './PvpSection';
import { TitleUnlockModal } from './TitleUnlockModal';
import EmptyBoardArt from '../EmptyBoardArt';
import './play.css';

/**
 * The live-game chip's name: stage first, then the name — but never the same
 * word twice, which is what a stored practice partner used to produce.
 */
function liveLabel(opponent: OpponentProfile): string {
  const stage = opponentStage(opponent) ?? opponent.shortName;
  if (!stage || opponent.name.toLowerCase().includes(stage.toLowerCase())) {
    return opponent.name;
  }
  return `${stage} · ${opponent.name}`;
}

/** The four ways into a game, all inside the single Play tab. */
type HubTab = 'online' | 'bot' | 'friend' | 'opening';

const HUB_MODES: ReadonlyArray<{ id: HubTab; label: string }> = [
  { id: 'online', label: 'Online' },
  { id: 'bot', label: 'Bots' },
  { id: 'friend', label: 'Friends' },
  { id: 'opening', label: 'Opening' },
];

export type PlayView =
  | 'new'
  | 'practice'
  | 'current'
  | 'bots'
  | 'match'
  | 'pvp'
  | 'friends'
  | 'history'
  | 'review';

/** The two-player lobby's starting state, as chosen outside the section. */
export interface PvpSetup {
  color: ColorChoice;
  timeControlId: string;
  autoCreate?: boolean;
  matchmaking?: boolean;
  hostCode?: string;
  joinCode?: string;
  /** A live online room to seat and open directly (Active Games). */
  openRoom?: PvpSession;
}

/** A view asked for from outside, e.g. Friends from the rail or a challenge. */
export interface PlayRequest {
  view: PlayView;
  nonce: number;
  /** A lobby to open with it: accepting a friend's challenge lands in its room. */
  pvp?: PvpSetup;
}

/**
 * The playing views share one live-game owner, so switching between them (and
 * back) keeps the position, clocks and move list intact. The unfinished game is
 * also stored in IndexedDB, so leaving the tab or reloading does not lose it.
 */
export interface PlaySectionProps {
  /**
   * Sends a finished game to the Review tab, where it is analysed on open.
   *
   * Without it "Review game" keeps its local replay view.
   */
  onReviewGame?: (gameId: string) => void;
  /**
   * A view requested from outside the section (the rail's Friends button). The
   * nonce makes every request distinct, so asking twice for the same view still
   * switches back to it.
   */
  openView?: PlayRequest | null;
}

export function PlaySection({ onReviewGame, openView }: PlaySectionProps = {}) {
  const [view, setView] = useState<PlayView>('new');
  /* Which setup pane the single Play tab is showing; all four ways into a
     game live behind one tab now, chosen by the mode strip above the hub. */
  const [hubTab, setHubTab] = useState<HubTab>('online');
  const [reviewId, setReviewId] = useState<string | null>(null);
  /* What the New Game split chose for the two-player lobby: a colour and a
     clock. The lobby owns the room itself, so only these two travel. */
  const [pvpSetup, setPvpSetup] = useState<PvpSetup | null>(null);
  /* One shared Stockfish worker serves both the human game and bot matches. */
  const engine = useStockfish();
  const game = usePlayGame(engine);
  const match = useBotMatch(engine);
  const { setVisible } = game;
  const setMatchVisible = match.setVisible;

  /* Only a board view can run the bot; the player's clock keeps its own time.
     Repertoire practice opens the same board, so it counts as one while its
     game is live. */
  const boardOpen =
    view === 'current' || (view === 'practice' && Boolean(game.session?.practice));

  useEffect(() => {
    setVisible(boardOpen);
  }, [boardOpen, setVisible]);

  useEffect(() => {
    setMatchVisible(view === 'match');
  }, [setMatchVisible, view]);

  /* The rail's Friends button asks for this view from outside the section. */
  useEffect(() => {
    if (!openView) return;
    /* A challenge carries the room it invites you into; plain view requests
       leave the previous lobby setup alone. */
    if (openView.pvp) setPvpSetup(openView.pvp);
    setView(openView.view);
    window.scrollTo({ top: 0 });
  }, [openView]);


  /* The account's live online rooms, listed only where they can be shown. */
  const liveRooms = useLiveRooms(view === 'current');

  const liveSession = game.session?.status === 'playing' ? game.session : null;
  const hasLiveGame = Boolean(liveSession);
  const hasUnfinished = hasLiveGame || Boolean(game.resumable);
  const resumeProfile = game.resumable ? profileFromRecord(game.resumable) : null;

  const resume = () => {
    if (liveSession) {
      setView('current');
      window.scrollTo({ top: 0 });
      return;
    }
    if (game.resumable && game.resumeGame(game.resumable)) {
      setView('current');
      window.scrollTo({ top: 0 });
    }
  };

  const openReview = (gameId: string) => {
    setReviewId(gameId);
    setView('review');
    window.scrollTo({ top: 0 });
  };

  const liveClock =
    liveSession && !liveSession.config.untimed
      ? formatClock(liveSession.playerColor === 'w' ? game.clock.whiteMs : game.clock.blackMs)
      : null;

  return (
    <div className="play">
      <div className="play-topbar">
        {/* One strip, in the order a player meets the room: getting a game,
            the spectating, then what has already happened. Every way into a
            game (online, bots, friends, an opening) is one Play tab with its
            own mode strip inside, so the bar no longer grows with each mode. */}
        <div className="play-tabs" role="tablist" aria-label="Playing views">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'new' || view === 'pvp' || view === 'practice'}
            className={`play-tabs__tab${
              view === 'new' || view === 'pvp' || view === 'practice' ? ' is-active' : ''
            }`}
            onClick={() => {
              setView('new');
              window.scrollTo({ top: 0 });
            }}
          >
            Play
            {game.session?.practice ? (
              <span className="play-tabs__dot" aria-label="Practice game in progress" />
            ) : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'bots' || view === 'match'}
            className={`play-tabs__tab${view === 'bots' || view === 'match' ? ' is-active' : ''}`}
            onClick={() => setView(match.session ? 'match' : 'bots')}
          >
            Watch
            {match.session && match.session.status !== 'finished' ? (
              <span className="play-tabs__dot" aria-label="Bot match in progress" />
            ) : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'current'}
            className={`play-tabs__tab${view === 'current' ? ' is-active' : ''}`}
            onClick={() => setView('current')}
          >
            Active Games
            {hasUnfinished ? (
              <span className="play-tabs__dot" aria-label="Game in progress" />
            ) : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'history' || view === 'review'}
            className={`play-tabs__tab${view === 'history' || view === 'review' ? ' is-active' : ''}`}
            onClick={() => setView('history')}
          >
            History
          </button>
        </div>

        {hasUnfinished && view !== 'current' ? (
          <button type="button" className="play-live" onClick={resume}>
            <span className="play-live__dot" aria-hidden="true" />
            <span className="play-live__label">
              {/* Version first: the chip truncates, and two Bryans share a
                  surname. */}
              {liveSession
                ? liveLabel(liveSession.opponent)
                : resumeProfile
                  ? liveLabel(resumeProfile)
                  : null}
            </span>
            {liveClock ? <span className="play-live__clock">{liveClock}</span> : null}
          </button>
        ) : null}
      </div>

      {view === 'new' ? (
        <div className="play-setup-page">
          <div className="play-mode" role="tablist" aria-label="Opponent">
            {HUB_MODES.map((mode) => (
              <button
                key={mode.id}
                type="button"
                role="tab"
                aria-selected={hubTab === mode.id}
                className={`play-mode__btn${hubTab === mode.id ? ' is-active' : ''}`}
                onClick={() => setHubTab(mode.id)}
              >
                {mode.label}
              </button>
            ))}
          </div>

          {hubTab === 'opening' ? (
            <PracticeSetupView
              onStart={(options: PracticeStartOptions) => {
                game.startPractice(options);
                setView('practice');
                window.scrollTo({ top: 0 });
              }}
            />
          ) : (
        <NewGameView
          tab={hubTab}
          hasLiveGame={hasLiveGame}
          resumable={game.resumable}
          resumeError={game.resumeError}
          onStart={(opponent, config) => {
            game.startGame(opponent, config);
            setView('current');
            /* The setup form is tall; bring the board into view immediately. */
            window.scrollTo({ top: 0 });
          }}
          onResume={resume}
          onAbandon={() => void game.abandonResumable()}
          onDismissResumeError={game.clearResumeError}
          onOpenOnline={(options) => {
            setPvpSetup(options);
            setView('pvp');
            window.scrollTo({ top: 0 });
          }}
          onOpenFriend={(options) => {
            setPvpSetup({ ...options, autoCreate: false });
            setView('pvp');
            window.scrollTo({ top: 0 });
          }}
        />
          )}
        </div>
      ) : null}

      {/* Practice has one way in — the hub's Opening mode — and one screen
          once started. A finished practice game returns to that mode. */}
      {view === 'practice' && game.session?.practice ? (
          <div className="practice-live">
            {game.session.practice ? <PracticeStrip practice={game.session.practice} /> : null}
            <CurrentGameView
              session={game.session}
              clock={game.clock}
              engine={engine}
              botThinking={game.botThinking}
              notice={game.notice}
              onMove={game.playMove}
              onPremove={game.queuePremove}
              onResign={game.resign}
              onDraw={() => void game.offerDraw()}
              onRematch={game.rematch}
              onNewGame={() => {
                setHubTab('opening');
                setView('new');
                window.scrollTo({ top: 0 });
              }}
              onHistory={() => setView('history')}
              onFlip={game.flipBoard}
              onReview={onReviewGame ?? openReview}
              onDismissNotice={game.clearNotice}
              practiceFeedback={
                game.session.practice ? (
                  <PracticeFeedback practice={game.session.practice} />
                ) : null
              }
            />
          </div>
      ) : null}

      {view === 'current' ? (
        game.session ? (
          <CurrentGameView
            session={game.session}
            clock={game.clock}
            engine={engine}
            botThinking={game.botThinking}
            notice={game.notice}
            onMove={game.playMove}
            onPremove={game.queuePremove}
            onResign={game.resign}
            onDraw={() => void game.offerDraw()}
            onRematch={game.rematch}
            onNewGame={() => setView('new')}
            onHistory={() => setView('history')}
            onFlip={game.flipBoard}
            onReview={onReviewGame ?? openReview}
            onDismissNotice={game.clearNotice}
          />
        ) : game.resumable && resumeProfile ? (
          <div className="play-empty-state play-empty-state--resume">
            <OpponentAvatar opponent={resumeProfile} size="xl" loading="eager" />
            <p className="play-eyebrow">Unfinished game</p>
            <h2>Resume your game against {resumeProfile.name}</h2>
            <p>
              {opponentStage(resumeProfile) ? `${opponentStage(resumeProfile)} · ` : ''}
              {game.resumable.player_color === 'w' ? 'White' : 'Black'} ·{' '}
              {game.resumable.sans.length}{' '}
              {game.resumable.sans.length === 1 ? 'move played' : 'moves played'} · saved on
              this device.
            </p>
            {game.resumeError ? (
              <p className="play-empty-state__error" role="alert">
                {game.resumeError}
              </p>
            ) : null}
            <div className="play-empty-state__actions">
              <button type="button" className="primary-btn" onClick={resume}>
                Resume game
              </button>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => void game.abandonResumable()}
              >
                Abandon
              </button>
            </div>
          </div>
        ) : (
          <div className="play-empty-state">
            {liveRooms.length > 0 ? (
              <>
                <p className="play-eyebrow">Online games</p>
                <h2>Pick up where you left off</h2>
                <p>
                  These rooms are still on the server. Rejoining seats you in the one you
                  left, and the board opens at the position it is really at.
                </p>
                <div className="play-empty-state__actions">
                  {liveRooms.map((entry: LiveRoom) => (
                    <button
                      key={entry.id}
                      type="button"
                      className="secondary-btn"
                      onClick={() => {
                        setPvpSetup({
                          color: entry.color,
                          timeControlId: entry.controlId,
                          openRoom: {
                            code: entry.code,
                            role: entry.role,
                            control: entry.control,
                            startedAt: Date.now(),
                            gameId: entry.id,
                          },
                        });
                        setView('pvp');
                        window.scrollTo({ top: 0 });
                      }}
                    >
                      Room {entry.code} · {pvpTimeControlLabel(entry.control)} ·{' '}
                      {entry.color === 'w' ? 'White' : 'Black'} ·{' '}
                      {entry.status === 'waiting' ? 'waiting for an opponent' : 'in play'}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <>
                <EmptyBoardArt />
                <p className="play-eyebrow">No game in progress</p>
                <h2>Your next game starts here</h2>
                <p>
                  Pick an opponent, choose a colour and set the clock. The board opens as
                  soon as you start.
                </p>
                <ul className="empty-points" aria-label="Game features">
                  <li>{PERSONALITY_OPPONENTS.length} personalities</li>
                  <li>Real clocks</li>
                  <li>Saved on this device</li>
                </ul>
              </>
            )}
            <button type="button" className="primary-btn" onClick={() => setView('new')}>
              Set up a game
            </button>
          </div>
        )
      ) : null}

      {view === 'bots' ? (
        <BotMatchSetupView
          onCancel={() => setView('new')}
          onStart={(config) => {
            match.start(config);
            setView('match');
            window.scrollTo({ top: 0 });
          }}
        />
      ) : null}

      {view === 'match' ? (
        match.session ? (
          <BotMatchView
            session={match.session}
            clock={match.clock}
            engine={engine}
            onPause={match.pause}
            onResume={match.resume}
            onRestart={match.restart}
            onStop={() => {
              match.stop();
              setView('bots');
            }}
            onSpeed={match.setSpeed}
            onReview={onReviewGame ?? openReview}
            onNewMatch={() => {
              match.stop();
              setView('bots');
            }}
          />
        ) : (
          <div className="play-empty-state">
            <EmptyBoardArt glyph="♜" />
            <p className="play-eyebrow">Watch mode</p>
            <h2>Two bots. One board.</h2>
            <p>
              Choose a white and a black opponent, then watch two different repertoires
              meet in real time.
            </p>
            <ul className="empty-points" aria-label="Watch match features">
              <li>Any pairing</li>
              <li>Three viewing paces</li>
              <li>Saved to history</li>
            </ul>
            <button type="button" className="primary-btn" onClick={() => setView('bots')}>
              Set up a match
            </button>
          </div>
        )
      ) : null}

      {view === 'pvp' ? (
        <PvpSection
          preferredColor={pvpSetup?.color}
          initialPresetId={pvpSetup?.timeControlId}
          autoCreate={pvpSetup?.autoCreate ?? false}
          matchmaking={pvpSetup?.matchmaking ?? false}
          hostCode={pvpSetup?.hostCode}
          joinCode={pvpSetup?.joinCode}
          openRoom={pvpSetup?.openRoom ?? null}
          onReview={onReviewGame ?? openReview}
          onExit={() => {
            setPvpSetup(null);
            setView('new');
          }}
        />
      ) : null}

      {view === 'friends' ? <FriendsView /> : null}

      {view === 'history' ? (
        <HistoryView onStartGame={() => setView('new')} onOpenGame={openReview} />
      ) : null}

      <TitleUnlockModal />

      {view === 'review' && reviewId ? (
        <GameReviewView
          key={reviewId}
          gameId={reviewId}
          onBack={() => setView('history')}
          onDeleted={() => {
            setReviewId(null);
            setView('history');
          }}
        />
      ) : null}
    </div>
  );
}

export default PlaySection;
