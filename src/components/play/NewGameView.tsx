import { useMemo, useState } from 'react';
import {
  GENERAL_BOT,
  GENERAL_BOT_ELO,
  OPPONENT_CATEGORIES,
  PERSONALITY_OPPONENTS,
  opponentFullName,
  opponentStage,
  withElo,
  type OpponentProfile,
} from '../../play/opponents.ts';
import {
  CUSTOM_ID,
  TIME_CONTROL_PRESETS,
  UNTIMED_ID,
  formatClock,
  formatTimeControl,
  validateCustomTime,
} from '../../play/timeControls.ts';
import { PVP_PRESETS } from '../../play/pvp.ts';
import {
  DEFAULT_SEED_RATING,
  isSeeded,
  latestRating,
  seedRatings,
  useRatingsMap,
} from '../../play/ratingStore.ts';
import { PLACEMENT_SEEDS } from '../../play/customRating.ts';
import { recoverClock } from '../../play/clock.ts';
import type { ActiveGameRecord, ColorChoice, GameConfig } from '../../play/types.ts';
import { OpponentAvatar } from './OpponentAvatar';
import { PlayerCard } from '../PlayerCard';
import { Flag } from '../Flag';
import { useLobbyPresence } from '../../play/lobbyPresence.ts';
import { newRoomCode } from '../../play/pvpOnline.ts';
import { clearChallenge, sendChallenge, type Challenge } from '../../sync/challenges.ts';
import { friendUserId } from '../../sync/friends.ts';
import { useFriends, useIncomingChallenges } from '../../sync/useFriends.ts';

/** Online and Friend run on the same room code; these are its quick clocks. */
const ONLINE_GROUPS: Array<{ label: string; hint: string; ids: readonly string[] }> = [
  { label: 'Bullet', hint: 'Under 3 min', ids: ['1+0', '1+1', '2+1'] },
  { label: 'Blitz', hint: '3–9 min', ids: ['3+0', '3+2', '5+0'] },
  { label: 'Rapid', hint: '10–29 min', ids: ['10+0', '10+5', '15+10'] },
  { label: 'Classical', hint: '30+ or no clock', ids: ['30+0', 'untimed', 'custom'] },
];

const FRIEND_TILE_IDS = [
  '1+0',
  '2+1',
  '3+0',
  '3+2',
  '5+0',
  '5+3',
  '10+0',
  '10+5',
  '15+10',
  '30+0',
  'unlimited',
] as const;

const COLOR_OPTIONS: Array<{ id: ColorChoice; label: string }> = [
  { id: 'w', label: 'White' },
  { id: 'random', label: 'Random' },
  { id: 'b', label: 'Black' },
];

export type HubTab = 'online' | 'bot' | 'friend';

export interface NewGameViewProps {
  hasLiveGame: boolean;
  resumable: ActiveGameRecord | null;
  resumeError: string | null;
  onStart: (opponent: OpponentProfile, config: GameConfig) => void;
  onResume: () => void;
  onAbandon: () => void;
  onDismissResumeError: () => void;
  /**
   * Online: quick pair asks the server for an opponent on the chosen clock;
   * `matchmaking: false` opens a room to hand out a code instead.
   */
  onOpenOnline: (options: {
    timeControlId: string;
    color: ColorChoice;
    autoCreate: boolean;
    matchmaking?: boolean;
  }) => void;
  /**
   * Friend: opens the room lobby with the chosen table. `hostCode` waits in a
   * room for a challenge this player sent; `joinCode` joins the one a friend
   * sent them.
   */
  onOpenFriend: (options: {
    timeControlId: string;
    color: ColorChoice;
    hostCode?: string;
    joinCode?: string;
  }) => void;
}

/**
 * The Play hub: one screen, two zones.
 *
 * Left is the setup card and its three ways to play (online, bot, friend); right
 * is the live match card, which owns the summary and the start control for
 * whichever tab is open. Nothing here asks the player to scroll between their
 * choices and the button that begins the game.
 */
export function NewGameView({
  hasLiveGame,
  resumable,
  resumeError,
  onStart,
  onResume,
  onAbandon,
  onDismissResumeError,
  onOpenOnline,
  onOpenFriend,
}: NewGameViewProps) {
  const [tab, setTab] = useState<HubTab>('online');
  /* One shelf is open at a time, like a bot menu rather than a filter. */
  const [openCategory, setOpenCategory] = useState<string | null>(
    PERSONALITY_OPPONENTS[0]?.category ?? null,
  );
  const [opponentId, setOpponentId] = useState<string>(PERSONALITY_OPPONENTS[0]?.id ?? 'freshman');
  const [generalElo, setGeneralElo] = useState<number>(GENERAL_BOT.elo);
  const [botColor, setBotColor] = useState<ColorChoice>('random');
  const [botTimeId, setBotTimeId] = useState<string>('5+0');
  const [customMinutes, setCustomMinutes] = useState('5');
  const [customIncrement, setCustomIncrement] = useState('3');
  const [onlineTimeId, setOnlineTimeId] = useState<string>('5+0');
  const [friendTimeId, setFriendTimeId] = useState<string>('10+0');
  const [friendColor, setFriendColor] = useState<ColorChoice>('random');
  const [seedOpen, setSeedOpen] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [confirmAbandon, setConfirmAbandon] = useState(false);

  const ratings = useRatingsMap();
  const seeded = isSeeded(ratings);
  const currentRating = latestRating(ratings);
  /* How many people have the app open — the honest number quick pair matches
     against, rather than a fabricated lobby size. */
  const online = useLobbyPresence();
  /* Friends are read only for the tab that shows them; challenges are polled
     from the whole hub so an invitation is not missed while reading the
     quick-pair grid. */
  const friends = useFriends(tab === 'friend');
  const challenges = useIncomingChallenges();
  const [cardUserId, setCardUserId] = useState<string | null>(null);
  const [challengeBusy, setChallengeBusy] = useState<string | null>(null);
  const [challengeNotice, setChallengeNotice] = useState<string | null>(null);
  const [challengeError, setChallengeError] = useState<string | null>(null);
  const friendLists = friends.lists;
  const friendProfiles = friends.profiles;

  const isGeneral = opponentId === GENERAL_BOT.id;
  const selected: OpponentProfile = isGeneral
    ? withElo(GENERAL_BOT, generalElo)
    : (PERSONALITY_OPPONENTS.find((opponent) => opponent.id === opponentId) ??
      PERSONALITY_OPPONENTS[0]);

  const custom = useMemo(
    () => validateCustomTime(customMinutes, customIncrement),
    [customMinutes, customIncrement],
  );

  const canStart = botTimeId !== CUSTOM_ID || custom.ok;
  const hasUnfinished = hasLiveGame || Boolean(resumable);

  const friendClock = friendTimeId === 'unlimited' ? 'Unlimited' : friendTimeId;

  const resumeClock = useMemo(() => {
    if (!resumable || resumable.untimed) return null;
    const recovered = recoverClock(
      {
        whiteMs: resumable.white_ms,
        blackMs: resumable.black_ms,
        active: resumable.active_clock,
        started: resumable.clock_started,
        paused: resumable.paused,
        savedAt: resumable.last_sync_at,
      },
      { now: Date.now(), chargeSide: resumable.player_color },
    );
    return formatClock(
      resumable.player_color === 'w' ? recovered.whiteMs : recovered.blackMs,
    );
  }, [resumable]);

  function startBotGame(force = false) {
    if (hasUnfinished && !force) {
      setConfirmRestart(true);
      return;
    }
    setConfirmRestart(false);

    let config: GameConfig;

    if (botTimeId === UNTIMED_ID) {
      config = {
        color: botColor,
        timeControlId: UNTIMED_ID,
        initialSeconds: 0,
        incrementSeconds: 0,
        untimed: true,
      };
    } else if (botTimeId === CUSTOM_ID) {
      const result = validateCustomTime(customMinutes, customIncrement);
      if (!result.ok) return;
      config = {
        color: botColor,
        timeControlId: `${CUSTOM_ID}-${result.initialSeconds}+${result.incrementSeconds}`,
        initialSeconds: result.initialSeconds,
        incrementSeconds: result.incrementSeconds,
        untimed: false,
      };
    } else {
      const control = TIME_CONTROL_PRESETS.find((entry) => entry.id === botTimeId);
      if (!control) return;
      config = {
        color: botColor,
        timeControlId: control.id,
        initialSeconds: control.initialSeconds,
        incrementSeconds: control.incrementSeconds,
        untimed: false,
      };
    }

    onStart(selected, config);
  }

  /** Quick pair: the server pairs this player with whoever is waiting. */
  function launchMatch(timeControlId: string) {
    onOpenOnline({ timeControlId, color: 'random', autoCreate: false, matchmaking: true });
  }

  /** Custom clock: opens a room to share, because a stranger would need the code. */
  function launchLobby(timeControlId: string) {
    onOpenOnline({ timeControlId, color: 'random', autoCreate: false, matchmaking: false });
  }

  /*
   * A challenge names its room up front: this client opens that room first and
   * only then writes the invitation, so a friend who accepts immediately still
   * finds somebody waiting in it.
   */
  async function challengeFriend(friendId: string) {
    setChallengeBusy(friendId);
    setChallengeError(null);
    setChallengeNotice(null);
    const code = newRoomCode();
    const error = await sendChallenge(friendId, code, friendTimeId);
    setChallengeBusy(null);
    if (error) {
      setChallengeError(error);
      return;
    }
    setCardUserId(null);
    onOpenFriend({ timeControlId: friendTimeId, color: 'w', hostCode: code });
    window.scrollTo({ top: 0 });
  }

  async function joinChallenge(challenge: Challenge) {
    await clearChallenge(challenge.id);
    challenges.refresh();
    onOpenFriend({ timeControlId: challenge.control, color: 'b', joinCode: challenge.code });
    window.scrollTo({ top: 0 });
  }

  const tabs: Array<{ id: HubTab; label: string; hint: string }> = [
    { id: 'online', label: 'Play Online', hint: 'Quick pair' },
    { id: 'bot', label: 'Play a Bot', hint: 'Personalities' },
    { id: 'friend', label: 'Play a Friend', hint: 'Room code' },
  ];

  const colourPicker = (value: ColorChoice, onChange: (next: ColorChoice) => void) => (
    <div className="play-segment play-segment--compact" role="group" aria-label="Your colour">
      {COLOR_OPTIONS.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={value === option.id}
          className={`play-segment__option${value === option.id ? ' is-selected' : ''}`}
          onClick={() => onChange(option.id)}
        >
          <span>{option.label}</span>
        </button>
      ))}
    </div>
  );

  const botClockPicker = (
    <div className="match-clock">
      <span className="match-clock__label">Time control</span>
      <div className="play-times-chips" role="group" aria-label="Time control">
        {TIME_CONTROL_PRESETS.map((control) => (
          <button
            key={control.id}
            type="button"
            aria-pressed={botTimeId === control.id}
            className={`play-time${botTimeId === control.id ? ' is-selected' : ''}`}
            onClick={() => setBotTimeId(control.id)}
          >
            {control.id}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={botTimeId === UNTIMED_ID}
          className={`play-time${botTimeId === UNTIMED_ID ? ' is-selected' : ''}`}
          onClick={() => setBotTimeId(UNTIMED_ID)}
        >
          Untimed
        </button>
        <button
          type="button"
          aria-pressed={botTimeId === CUSTOM_ID}
          className={`play-time${botTimeId === CUSTOM_ID ? ' is-selected' : ''}`}
          onClick={() => setBotTimeId(CUSTOM_ID)}
        >
          Custom
        </button>
      </div>

      {botTimeId === CUSTOM_ID ? (
        <div className="play-custom play-custom--tight">
          <label className="play-custom__field">
            <span>Minutes</span>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={180}
              step={1}
              value={customMinutes}
              onChange={(event) => setCustomMinutes(event.target.value)}
            />
          </label>
          <span className="play-custom__plus" aria-hidden="true">
            +
          </span>
          <label className="play-custom__field">
            <span>Increment (s)</span>
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={60}
              step={1}
              value={customIncrement}
              onChange={(event) => setCustomIncrement(event.target.value)}
            />
          </label>
          <p className={`play-custom__hint${custom.ok ? '' : ' is-error'}`}>
            {custom.ok
              ? `Plays as ${formatTimeControl(custom.initialSeconds, custom.incrementSeconds)}.`
              : (custom.error ?? 'Check the custom time control.')}
          </p>
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="play-hub">
      <div className="play-hub__tabs" role="tablist" aria-label="How to play">
        {tabs.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={tab === entry.id}
            className={`play-hub__tab${tab === entry.id ? ' is-active' : ''}`}
            onClick={() => setTab(entry.id)}
          >
            <strong>{entry.label}</strong>
            <span>{entry.hint}</span>
          </button>
        ))}
      </div>

      <section className="play-hub__setup" aria-label="Game setup">
        {resumable ? (
          <div className="play-resume play-resume--tight" role="status">
            <OpponentAvatar
              opponent={
                PERSONALITY_OPPONENTS.find((entry) => entry.id === resumable.opponent_id) ?? selected
              }
              size="sm"
              loading="eager"
            />
            <div className="play-resume__body">
              <p className="play-resume__title">Unfinished game saved</p>
              <p className="play-resume__meta">
                {resumable.player_color === 'w' ? 'White' : 'Black'} ·{' '}
                {resumable.sans.length} {resumable.sans.length === 1 ? 'move' : 'moves'}
                {resumeClock ? ` · your clock ≈ ${resumeClock}` : ''}
              </p>
            </div>
            <div className="play-resume__actions">
              <button type="button" className="primary-btn" onClick={onResume}>
                Resume
              </button>
              {confirmAbandon ? (
                <button
                  type="button"
                  className="play-link"
                  onClick={() => {
                    setConfirmAbandon(false);
                    onAbandon();
                  }}
                >
                  Abandon
                </button>
              ) : (
                <button
                  type="button"
                  className="play-link"
                  onClick={() => setConfirmAbandon(true)}
                >
                  Discard
                </button>
              )}
            </div>
          </div>
        ) : null}

        {hasLiveGame && !resumable ? (
          <div className="play-resume play-resume--tight" role="status">
            <span className="play-resume__live-dot" aria-hidden="true" />
            <div className="play-resume__body">
              <p className="play-resume__title">Your board is still open</p>
            </div>
            <div className="play-resume__actions">
              <button type="button" className="primary-btn" onClick={onResume}>
                Back to board
              </button>
            </div>
          </div>
        ) : null}

        {resumeError ? (
          <div className="play-error" role="alert">
            <span>{resumeError}</span>
            <button type="button" onClick={onDismissResumeError} aria-label="Dismiss message">
              ×
            </button>
          </div>
        ) : null}

        <div className="play-hub__body">
          {tab === 'online' ? (
            <div className="online-pair">
              <div className="online-pair__head">
                <div>
                  <h2>Quick pairing</h2>
                  <p>Pick a clock — we find you an opponent.</p>
                </div>
                <span className="online-live">
                  <span className="online-live__dot" aria-hidden="true" />
                  {online.ready
                    ? `${online.count} ${online.count === 1 ? 'player' : 'players'} online`
                    : 'Connecting…'}
                </span>
              </div>

              <div className="online-groups">
                {ONLINE_GROUPS.map((group) => (
                  <section key={group.label} className="online-group">
                    <div className="online-group__head">
                      <span>{group.label}</span>
                      <small>{group.hint}</small>
                    </div>
                    <div className="online-grid" role="group" aria-label={`${group.label} clocks`}>
                      {group.ids.map((id) => {
                        if (id === 'untimed') {
                          return (
                            <button
                              key={id}
                              type="button"
                              className="online-tile"
                              onMouseEnter={() => setOnlineTimeId('unlimited')}
                              onFocus={() => setOnlineTimeId('unlimited')}
                              onClick={() => launchMatch('unlimited')}
                            >
                              <strong>Untimed</strong>
                              <span>No clock</span>
                            </button>
                          );
                        }
                        if (id === 'custom') {
                          return (
                            <button
                              key={id}
                              type="button"
                              className="online-tile online-tile--custom"
                              onClick={() => launchLobby('5+3')}
                            >
                              <strong>Custom</strong>
                              <span>Own clock</span>
                            </button>
                          );
                        }
                        const preset = PVP_PRESETS.find((entry) => entry.id === id);
                        return (
                          <button
                            key={id}
                            type="button"
                            className="online-tile"
                                                          onMouseEnter={() => setOnlineTimeId(id)}
                              onFocus={() => setOnlineTimeId(id)}
                              onClick={() => launchMatch(id)}
                          >
                            <strong>{id}</strong>
                            <span>{preset?.category ?? 'Blitz'}</span>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>

              <div className="calibration">
                {!seeded ? (
                  <>
                    <button
                      type="button"
                      className="calibration__pill"
                      aria-expanded={seedOpen}
                      onClick={() => setSeedOpen((value) => !value)}
                    >
                      Starting rating: {DEFAULT_SEED_RATING} <span aria-hidden="true">▾</span>
                    </button>
                    {seedOpen ? (
                      <div
                        className="play-menu calibration__menu"
                        role="group"
                        aria-label="Starting rating"
                      >
                        <p className="play-menu__label">Starting rating</p>
                        {PLACEMENT_SEEDS.map((seed) => (
                          <button
                            key={seed.id}
                            type="button"
                            className="play-menu__item"
                            onClick={() => {
                              setSeedOpen(false);
                              void seedRatings(seed.rating);
                            }}
                          >
                            <span className="play-menu__item-main">
                              <strong>{seed.rating}</strong>
                              <small>{seed.label}</small>
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </>
                ) : (
                  <p className="calibration__note calibration__note--rated">
                    Rated {currentRating} · pools update after every game
                  </p>
                )}
              </div>
            </div>
          ) : null}

          {tab === 'bot' ? (
            <div className="bot-list">
              <div className="bot-accordion">
                <button
                  type="button"
                  aria-pressed={isGeneral}
                  className={`bot-row${isGeneral ? ' is-selected' : ''}`}
                  onClick={() => setOpponentId(GENERAL_BOT.id)}
                >
                  <OpponentAvatar opponent={GENERAL_BOT} size="sm" loading="eager" />
                  <span className="bot-row__label">General Bot</span>
                  <span className="bot-row__count">Engine</span>
                </button>

                {OPPONENT_CATEGORIES.map((category) => {
                  const opponents = PERSONALITY_OPPONENTS.filter(
                    (opponent) => opponent.category === category.id,
                  );
                  if (opponents.length === 0) return null;
                  const open = openCategory === category.id;
                  return (
                    <section
                      key={category.id}
                      className={`bot-cat${open ? ' is-open' : ''}`}
                    >
                      <button
                        type="button"
                        className="bot-row"
                        aria-expanded={open}
                        onClick={() => setOpenCategory(open ? null : category.id)}
                      >
                        <OpponentAvatar opponent={opponents[0]} size="sm" loading="eager" />
                        <span className="bot-row__label">{category.label}</span>
                        <span className="bot-row__count">
                          {opponents.length} {opponents.length === 1 ? 'bot' : 'bots'}
                        </span>
                      </button>

                      {open ? (
                        <div className="bot-grid">
                          {opponents.map((opponent) => {
                            const active = opponent.id === opponentId;
                            const name = opponentFullName(opponent);
                            return (
                              <button
                                key={opponent.id}
                                type="button"
                                title={name}
                                aria-pressed={active}
                                aria-label={name}
                                className={`bot-tile${active ? ' is-selected' : ''}`}
                                onClick={() => setOpponentId(opponent.id)}
                              >
                                <OpponentAvatar opponent={opponent} size="lg" loading="eager" />
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                    </section>
                  );
                })}
              </div>
            </div>
          ) : null}

          {tab === 'friend' ? (
            <div className="friend-setup">
              <div className="friend-setup__head">
                <h2>Play a friend</h2>
                <p>Pick a friend to challenge, or hand out a room code.</p>
              </div>

              {challenges.challenges.length > 0 ? (
                <div className="challenge-banner" role="status">
                  {challenges.challenges.map((challenge) => {
                    const from = friendProfiles.get(challenge.from_user);
                    return (
                      <div className="challenge-banner__row" key={challenge.id}>
                        <Flag code={from?.country} size="sm" />
                        <p>
                          <strong>{from?.display_name ?? 'A friend'}</strong> challenges
                          you · {challenge.control}
                        </p>
                        <button
                          type="button"
                          className="play-action"
                          onClick={() => void joinChallenge(challenge)}
                        >
                          Join
                        </button>
                        <button
                          type="button"
                          className="play-action"
                          onClick={() => {
                            void clearChallenge(challenge.id);
                            challenges.refresh();
                          }}
                        >
                          Dismiss
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              <div className="friend-setup__row">
                <span className="friend-row__label">Time control</span>
                <div className="play-times-chips" role="group" aria-label="Time control">
                  {FRIEND_TILE_IDS.map((id) => {
                    const preset = PVP_PRESETS.find((entry) => entry.id === id);
                    const label = preset?.untimed
                      ? 'Unlimited'
                      : preset
                        ? `${preset.initialSeconds / 60}+${preset.bonusSeconds}`
                        : id;
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={friendTimeId === id}
                        className={`play-time${friendTimeId === id ? ' is-selected' : ''}`}
                        onClick={() => setFriendTimeId(id)}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="friend-setup__row">
                <span className="friend-row__label">Your side</span>
                {colourPicker(friendColor, setFriendColor)}
              </div>

              <div className="friend-setup__row">
                <span className="friend-row__label">Challenge a friend</span>
                {challengeError ? (
                  <p className="play-error" role="alert">
                    {challengeError}
                  </p>
                ) : null}
                {friendLists && friendLists.friends.length > 0 ? (
                  <ul className="friends-list">
                    {friendLists.friends.map((row) => {
                      const id = friendUserId(row, friendLists.me);
                      const person = friendProfiles.get(id);
                      const here = online.onlineIds.has(id);
                      return (
                        <li key={row.id} className="friend-row">
                          <span
                            className={`friend-row__dot${here ? ' is-online' : ''}`}
                            aria-label={here ? 'Online' : 'Offline'}
                          />
                          <Flag code={person?.country} size="sm" />
                          <button
                            type="button"
                            className="friend-row__name friend-row__link"
                            onClick={() => setCardUserId(id)}
                          >
                            {person?.display_name ?? 'Player'}
                          </button>
                          <span className="friend-row__elo">{person?.elo ?? '—'}</span>
                          <button
                            type="button"
                            className="play-action friend-row__action"
                            disabled={challengeBusy === id}
                            onClick={() => void challengeFriend(id)}
                          >
                            {challengeBusy === id ? 'Sending…' : 'Challenge'}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="friend-code__hint">
                    {friendLists
                      ? 'No friends yet — add someone in the Friends tab, then come back.'
                      : 'Sign in from the account menu to see your friends here.'}
                  </p>
                )}
                {challengeNotice ? (
                  <p className="friends-notice" role="status">
                    {challengeNotice}
                  </p>
                ) : null}
              </div>

              <div className="friend-setup__row">
                <span className="friend-row__label">Room code</span>
                <div className="friend-code">
                  <p>
                    The room code and its copy button appear the moment the room opens.
                  </p>
                  <button
                    type="button"
                    className="play-action"
                    onClick={() => onOpenFriend({ timeControlId: friendTimeId, color: friendColor })}
                  >
                    Open room lobby
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </section>

      <aside className="play-hub__match" aria-label="Match summary">
        <div className="match-card">
          {tab === 'bot' ? (
            <>
              <div className="match-card__head">
                <OpponentAvatar opponent={selected} size="lg" loading="eager" />
                <div className="match-card__identity">
                  <p className="play-eyebrow">
                    {selected.kind === 'general'
                      ? 'Configurable engine'
                      : 'Personality opponent'}
                  </p>
                  <h2>{selected.name}</h2>
                  <p className="match-card__meta">
                    {opponentStage(selected)
                      ? `${opponentStage(selected)} · ${selected.elo} Elo`
                      : `${selected.elo} Elo`}
                  </p>
                </div>
              </div>

              <div className="match-card__scroll">
              <p className="match-card__bio">{selected.style}</p>

              {isGeneral ? (
                <div className="play-bot-range play-bot-range--card">
                  <div className="play-bot-range__head">
                    <label htmlFor="general-elo">Strength</label>
                    <output htmlFor="general-elo">{generalElo} Elo</output>
                  </div>
                  <input
                    id="general-elo"
                    type="range"
                    min={GENERAL_BOT_ELO.min}
                    max={GENERAL_BOT_ELO.max}
                    step={GENERAL_BOT_ELO.step}
                    value={generalElo}
                    onChange={(event) => setGeneralElo(Number(event.target.value))}
                  />
                </div>
              ) : null}

              <div className="match-card__pick">
                <span className="match-card__pick-label">Play as</span>
                {colourPicker(botColor, setBotColor)}
              </div>

              {botClockPicker}
              </div>

              <div className="match-card__foot">
              {confirmRestart ? (
                <div className="play-restart" role="alert">
                  <p>
                    {hasLiveGame
                      ? 'A game is in progress. Starting a new one abandons it.'
                      : 'An unfinished game is saved. Starting a new one abandons it.'}
                  </p>
                  <div className="play-restart__actions">
                    <button
                      type="button"
                      className="primary-btn"
                      onClick={() => startBotGame(true)}
                    >
                      Start new game
                    </button>
                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={() => setConfirmRestart(false)}
                    >
                      Keep current
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    className="primary-btn match-card__cta"
                    onClick={() => startBotGame()}
                    disabled={!canStart}
                  >
                    Start Game
                  </button>
                  <p className={`play-hint${!canStart ? ' is-error' : ''}`}>
                    {!canStart
                      ? (custom.error ?? 'Choose a valid time control.')
                      : 'Clocks start after your first move.'}
                  </p>
                </>
              )}
              </div>
            </>
          ) : null}

          {tab === 'online' ? (
            <>
              <div className="match-card__head match-card__head--plain">
                <div className="match-card__identity">
                  <p className="play-eyebrow">Play online</p>
                  <h2>Quick pair</h2>
                  <p className="match-card__meta">
                    {seeded ? `Rated ${currentRating}` : 'Unrated until you place'}
                  </p>
                </div>
              </div>

              <div className="match-card__scroll">
                <p className="match-card__bio">
                                              Pick a clock on the left. Quick pair puts you in the queue and seats the first player who is waiting on the same clock.
                </p>

                <dl className="match-card__facts">
                  <div>
                    <dt>Colour</dt>
                    <dd>Random</dd>
                  </div>
                  <div>
                    <dt>Opponent</dt>
                    <dd>Open seat</dd>
                  </div>
                </dl>
              </div>

              <div className="match-card__foot">
                <button
                  type="button"
                  className="primary-btn match-card__cta"
                  onClick={() =>
                    onlineTimeId === 'custom' ? launchLobby('5+3') : launchMatch(onlineTimeId)
                  }
                >
                  Find a match
                </button>
                <p className="play-hint">
                  Pairing seats you against the first player waiting on this clock. The host plays White, the guest who joins plays
                  Black.
                </p>
              </div>
            </>
          ) : null}

          {tab === 'friend' ? (
            <>
              <div className="match-card__head match-card__head--plain">
                <div className="match-card__identity">
                  <p className="play-eyebrow">Play a friend</p>
                  <h2>Private room</h2>
                  <p className="match-card__meta">{friendClock} · code shared</p>
                </div>
              </div>

              <div className="match-card__scroll">
                <dl className="match-card__facts">
                  <div>
                    <dt>Colour</dt>
                    <dd>{COLOR_OPTIONS.find((option) => option.id === friendColor)?.label}</dd>
                  </div>
                  <div>
                    <dt>Opponent</dt>
                    <dd>Invited friend</dd>
                  </div>
                </dl>
              </div>

              <div className="match-card__foot">
                <button
                  type="button"
                  className="primary-btn match-card__cta"
                  onClick={() => onOpenFriend({ timeControlId: friendTimeId, color: friendColor })}
                >
                  Create room
                </button>
                <p className="play-hint">
                  {friendColor === 'random'
                    ? 'Colours are assigned randomly when your friend joins.'
                    : friendColor === 'w'
                      ? 'You take White. Share the code and your friend joins as Black.'
                      : 'You take Black. Your friend hosts the room as White.'}
                </p>
              </div>
            </>
          ) : null}
        </div>
      </aside>

      {cardUserId ? (
        <PlayerCard
          userId={cardUserId}
          relation="friend"
          online={online.onlineIds.has(cardUserId)}
          challengeLabel={friendClock}
          busy={challengeBusy === cardUserId}
          onClose={() => setCardUserId(null)}
          onChallenge={(id) => void challengeFriend(id)}
        />
      ) : null}
    </div>
  );
}
