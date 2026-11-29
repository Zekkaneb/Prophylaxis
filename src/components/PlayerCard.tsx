import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { countryName } from '../profile/countries.ts';
import { playerDisplayName } from '../profile/playerProfile.ts';
import { AvatarImage } from './AvatarImage';
import { Spinner } from './Progress';
import { usePlayerProfile } from '../profile/usePlayerProfile.ts';
import { titleForRating, type TitleId } from '../play/titles.ts';
import { useTitleState } from '../play/titleStore.ts';
import { latestRating, useRatingsMap } from '../play/ratingStore.ts';
import { RATING_CATEGORIES, type RatingCategory } from '../play/customRating.ts';
import { listPlayedGames } from '../play/gameStore.ts';
import { gameOutcome, type PlayedGameRecord } from '../play/types.ts';
import { useLobbyPresence } from '../play/lobbyPresence.ts';
import {
  loadPublicDetail,
  profileJoinedAt,
  profilesByIds,
  type PublicProfile,
  type PublicProfileDetail,
} from '../sync/profiles.ts';
import { Flag } from './Flag';
import { PlayerNameplate } from './PlayerNameplate';
import './player-card.css';

/**
 * A player's profile: the card behind every name you can click.
 *
 * The header is who they are, the four cards are how they stand in each time
 * control, and the tabs split the rest into a summary, the games themselves and
 * the numbers behind the ratings.
 *
 * What a visitor can see is what the player publishes. Their games stay in
 * their own account, so the Games tab is only real for the player themself —
 * everyone else's is a plain statement of that limit rather than empty rows
 * pretending the games do not exist.
 */

export type ProfileRelation = 'self' | 'friend' | 'incoming' | 'outgoing' | 'none';

type Tab = 'overview' | 'games' | 'stats';

const TAB_LABEL: Record<Tab, string> = {
  overview: 'Overview',
  games: 'Games',
  stats: 'Stats',
};

const CATEGORY_LABEL: Record<RatingCategory, string> = {
  bullet: 'Bullet',
  blitz: 'Blitz',
  rapid: 'Rapid',
  classical: 'Classical',
};

/* One line-art glyph per clock, drawn in currentColor. */
const GLYPH_PROPS = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
  focusable: false,
};

function ClockGlyph() {
  return (
    <svg {...GLYPH_PROPS}>
      <circle cx="12" cy="13" r="7.6" />
      <path d="M12 9.2v4l2.6 1.6M9.6 3.2h4.8" />
    </svg>
  );
}

function BoltGlyph() {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M13.4 2.8 6.2 13.4h4.8L10.6 21.2l7.2-10.6h-4.8z" />
    </svg>
  );
}

function HourglassGlyph() {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M7 3h10M7 21h10M8.2 3c0 4.2 3.8 5.2 3.8 9s-3.8 4.8-3.8 9M15.8 3c0 4.2-3.8 5.2-3.8 9s3.8 4.8 3.8 9" />
    </svg>
  );
}

function SunGlyph() {
  return (
    <svg {...GLYPH_PROPS}>
      <circle cx="12" cy="12" r="4.1" />
      <path d="M12 2.6v2.5M12 18.9v2.5M4.3 4.3l1.8 1.8M17.9 17.9l1.8 1.8M2.6 12h2.5M18.9 12h2.5M4.3 19.7l1.8-1.8M17.9 6.1l1.8-1.8" />
    </svg>
  );
}

const CATEGORY_GLYPH: Record<RatingCategory, () => ReactElement> = {
  bullet: ClockGlyph,
  blitz: BoltGlyph,
  rapid: HourglassGlyph,
  classical: SunGlyph,
};

/** One rating card: the number, the last move, and the shape of the recent games. */
function RatingCard({
  category,
  rating,
  delta,
  history,
}: {
  category: RatingCategory;
  rating: number | null;
  delta: number | null;
  history: number[];
}) {
  const Glyph = CATEGORY_GLYPH[category];
  const up = (delta ?? 0) > 0;

  return (
    <article className="profile-rating" data-category={category}>
      <header className="profile-rating__head">
        <span className="profile-rating__glyph">
          <Glyph />
        </span>
        <span className="profile-rating__label">{CATEGORY_LABEL[category]}</span>
        {delta !== null && delta !== 0 ? (
          <span
            className={`profile-rating__delta ${up ? 'is-up' : 'is-down'}`}
            title={`${up ? 'Up' : 'Down'} ${Math.abs(delta).toFixed(1)} in the last rated game`}
          >
            {up ? '↑' : '↓'} {Math.abs(delta).toFixed(0)}
          </span>
        ) : null}
      </header>

      <strong className="profile-rating__value">
        {rating === null ? '—' : rating.toFixed(0)}
      </strong>

      <RatingGraph points={history} label={`${CATEGORY_LABEL[category]} rating trend`} />
    </article>
  );
}

/** A filled sparkline, the way a rating graph reads: area under a bright line. */
function RatingGraph({ points, label }: { points: number[]; label: string }) {
  if (points.length < 2) {
    return <div className="profile-rating__graph is-empty" aria-hidden="true" />;
  }

  const width = 150;
  const height = 52;
  const pad = 4;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const xy = points.map((point, index) => {
    const x = pad + (index / (points.length - 1)) * (width - pad * 2);
    const y = height - pad - ((point - min) / span) * (height - pad * 2);
    return [x, y] as const;
  });
  const line = xy
    .map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`)
    .join(' ');
  const area = `${line} L${width - pad} ${height} L${pad} ${height} Z`;
  const trendUp = points[points.length - 1] >= points[0];

  return (
    <svg
      className={`profile-rating__graph ${trendUp ? 'is-up' : 'is-down'}`}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`${label}: ${trendUp ? 'up' : 'down'} from ${points[0]} to ${
        points[points.length - 1]
      }`}
    >
      <path className="profile-rating__area" d={area} />
      <path className="profile-rating__line" d={line} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function joinedLabel(createdAt: string | null | undefined): string {
  if (!createdAt) return '—';
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
}

function dayLabel(at: number): string {
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export interface PlayerCardProps {
  /** The player to show. Omit, with `self`, for this device's own profile. */
  userId?: string;
  /** Read the local player instead of a published row. */
  self?: boolean;
  relation: ProfileRelation;
  /** Their account is connected right now. */
  online: boolean;
  /** The clock the challenge button should use, when there is one. */
  challengeLabel?: string | null;
  onClose: () => void;
  onChallenge?: (userId: string) => void;
  onAddFriend?: (userId: string) => void;
  onAccept?: (userId: string) => void;
  onRemove?: (userId: string) => void;
  /** Opens one of this device's finished games in the reviewer. */
  onReviewGame?: (gameId: string) => void;
  busy?: boolean;
  notice?: string | null;
}

export function PlayerCard({
  userId,
  self = false,
  relation,
  online,
  challengeLabel,
  onClose,
  onChallenge,
  onAddFriend,
  onAccept,
  onRemove,
  onReviewGame,
  busy = false,
  notice = null,
}: PlayerCardProps) {
  const localProfile = usePlayerProfile();
  const localRatings = useRatingsMap();
  const localTitle = useTitleState();
  const presence = useLobbyPresence();

  const [profile, setProfile] = useState<PublicProfile | null>(null);
  const [detail, setDetail] = useState<PublicProfileDetail | null>(null);
  const [joined, setJoined] = useState<string | null>(null);
  const [games, setGames] = useState<PlayedGameRecord[]>([]);
  const [loading, setLoading] = useState(!self);
  const [tab, setTab] = useState<Tab>('overview');

  /* Another player: the published name first, then whatever else they publish. */
  useEffect(() => {
    if (self || !userId) return;
    let alive = true;
    setLoading(true);
    setProfile(null);
    setDetail(null);
    setGames([]);
    setTab('overview');
    void Promise.all([
      profilesByIds([userId]),
      profileJoinedAt(userId),
      loadPublicDetail(userId),
    ]).then(([rows, joinedAt, extra]) => {
      if (!alive) return;
      setProfile(rows.get(userId) ?? null);
      setJoined(joinedAt);
      setDetail(extra);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [self, userId]);

  /* Yourself: the games are on this device, so the history is real. */
  useEffect(() => {
    if (!self) return;
    let alive = true;
    setTab('overview');
    void listPlayedGames(120).then((rows) => {
      if (alive) setGames(rows);
    });
    return () => {
      alive = false;
    };
  }, [self]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const name = self
    ? playerDisplayName(localProfile) || 'You'
    : (profile?.display_name ?? 'Player');
  /* The name and the picture arrive with the public row. Until they do the
     header shows a spinner instead of the word "Loading…", which said nothing
     about whose card this is. */
  const awaitingName = !self && loading && !profile;
  const avatar = self ? localProfile.avatar ?? null : detail?.avatar ?? null;
  const country = self ? localProfile.country : profile?.country ?? null;
  const title: TitleId | null = self
    ? localTitle.worn
    : profile
      ? titleForRating(profile.elo)
      : null;
  const rating = self ? latestRating(localRatings) : profile?.elo ?? null;
  /* The caller may already know (the friends list does); presence fills in the
     rest, which is every other name that can be clicked. */
  const here = self || online || presence.onlineIds.has(userId ?? '');

  /* Both sides of the card, flattened to the same four rows. */
  const cards = useMemo(
    () =>
      RATING_CATEGORIES.map((category) => {
        if (self) {
          const row = localRatings[category];
          return {
            category,
            rating: row?.rating ?? null,
            delta: row?.last_delta ?? null,
            history: row?.history ?? [],
            peak: row?.peak ?? null,
            played: row?.games_played ?? 0,
            streak: row?.streak ?? 0,
          };
        }
        const published = detail?.ratings[category];
        return {
          category,
          rating: published?.rating ?? null,
          delta: published?.delta ?? null,
          history: published?.history ?? [],
          peak: null,
          played: 0,
          streak: 0,
        };
      }),
    [detail, localRatings, self],
  );

  const record = useMemo(() => {
    let wins = 0;
    let draws = 0;
    let losses = 0;
    for (const game of games) {
      const outcome = gameOutcome(game);
      if (outcome.tone === 'win') wins += 1;
      else if (outcome.tone === 'draw') draws += 1;
      else losses += 1;
    }
    return { wins, draws, losses, total: games.length };
  }, [games]);

  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('') || '?';

  const gamesBody = (limit: number) => (
    <ul className="profile-games">
      {games.slice(0, limit).map((game) => {
        const outcome = gameOutcome(game);
        return (
          <li key={game.game_id} className="profile-games__row">
            <span className={`profile-games__score is-${outcome.tone}`} aria-label={outcome.label}>
              {outcome.label}
            </span>
            <span className="profile-games__who">
              <strong>{game.opponent_name || 'Opponent'}</strong>
              <small>
                {game.player_color === 'w' ? 'White' : 'Black'} ·{' '}
                {game.initial_seconds
                  ? `${Math.round(game.initial_seconds / 60)}+${game.increment_seconds}`
                  : 'Untimed'}{' '}
                · {dayLabel(game.ended_at)}
              </small>
            </span>
            {onReviewGame ? (
              <button
                type="button"
                className="profile-games__open"
                onClick={() => onReviewGame(game.game_id)}
              >
                Review
              </button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className="player-card">
      <button
        type="button"
        className="player-card__scrim"
        aria-label="Close profile"
        onClick={onClose}
      />

      <section className="player-card__panel" role="dialog" aria-modal="true" aria-label={`${name}'s profile`}>
        <header className="player-card__head">
          <span className="player-card__avatar" aria-hidden="true">
            <AvatarImage src={avatar} fallback={initials} />
          </span>

          <div className="player-card__who">
            <h2>
              {awaitingName ? <Spinner size="sm" /> : null}
              <PlayerNameplate name={name} title={title} size="lg" showRating={false} />
              <Flag code={country} size="md" />
              {self ? <span className="player-card__you">You</span> : null}
            </h2>

            <p className="player-card__sub">
              <span>{countryName(country) ?? 'No flag chosen'}</span>
              {rating ? <span className="player-card__rating">{rating}</span> : null}
              <span className={here ? 'player-card__online' : 'player-card__offline'}>
                {here ? (
                  <>
                    <span className="friend-row__dot is-online" aria-hidden="true" />
                    Online now
                  </>
                ) : (
                  'Offline'
                )}
              </span>
              <span className="player-card__meta-item">
                Joined {self ? 'this device' : joinedLabel(joined)}
              </span>
              {self ? (
                <span className="player-card__meta-item">
                  {record.total} game{record.total === 1 ? '' : 's'}
                </span>
              ) : null}
            </p>
          </div>

          <div className="player-card__head-actions">
            {relation === 'friend' && onChallenge && userId ? (
              <button
                type="button"
                className="primary-btn"
                disabled={busy}
                onClick={() => onChallenge(userId)}
              >
                Challenge{challengeLabel ? ` · ${challengeLabel}` : ''}
              </button>
            ) : null}
            {relation === 'none' && onAddFriend && userId ? (
              <button
                type="button"
                className="play-action"
                disabled={busy}
                onClick={() => onAddFriend(userId)}
              >
                Add friend
              </button>
            ) : null}
            {relation === 'outgoing' ? (
              <span className="player-card__pending">Request sent</span>
            ) : null}
            {relation === 'incoming' && onAccept && userId ? (
              <button
                type="button"
                className="play-action"
                disabled={busy}
                onClick={() => onAccept(userId)}
              >
                Accept request
              </button>
            ) : null}
            {relation === 'friend' && onRemove && userId ? (
              <button
                type="button"
                className="play-action"
                disabled={busy}
                onClick={() => onRemove(userId)}
              >
                Remove friend
              </button>
            ) : null}
            <button type="button" className="player-card__close" onClick={onClose} aria-label="Close">
              ✕
            </button>
          </div>
        </header>

        <nav className="player-card__tabs" role="tablist" aria-label="Profile sections">
          {(Object.keys(TAB_LABEL) as Tab[]).map((entry) => (
            <button
              key={entry}
              type="button"
              role="tab"
              aria-selected={tab === entry}
              className={`player-card__tab${tab === entry ? ' is-active' : ''}`}
              onClick={() => setTab(entry)}
            >
              {TAB_LABEL[entry]}
              {entry === 'games' && self ? ` (${record.total})` : ''}
            </button>
          ))}
        </nav>

        <div className="player-card__body">
          {tab === 'overview' ? (
            <>
              <div className="player-card__ratings">
                {cards.map((card) => (
                  <RatingCard
                    key={card.category}
                    category={card.category}
                    rating={card.rating}
                    delta={card.delta}
                    history={card.history}
                  />
                ))}
              </div>

              {self ? (
                <section className="player-card__section">
                  <div className="player-card__section-head">
                    <h3>Recent games</h3>
                    {record.total > 0 ? (
                      <button
                        type="button"
                        className="player-card__link"
                        onClick={() => setTab('games')}
                      >
                        All games
                      </button>
                    ) : null}
                  </div>
                  {record.total === 0 ? (
                    <p className="player-card__hint">
                      No finished games yet. Play one and the result, the opponent and the
                      review all land here.
                    </p>
                  ) : (
                    gamesBody(5)
                  )}
                </section>
              ) : (
                <p className="player-card__hint">
                  {detail
                    ? 'Ratings and graphs are what this player publishes. Their games stay in their own account.'
                    : 'This player has not published per-format ratings yet — only their overall rating is public.'}
                </p>
              )}
            </>
          ) : null}

          {tab === 'games' ? (
            self ? (
              record.total === 0 ? (
                <p className="player-card__hint">
                  No finished games yet. Every completed game — against a bot or a person —
                  is listed here.
                </p>
              ) : (
                gamesBody(60)
              )
            ) : (
              <p className="player-card__hint">
                Games are kept in each player&rsquo;s own account, so another player&rsquo;s
                history is not readable from here. Their published ratings and graphs are on
                the Overview tab.
              </p>
            )
          ) : null}

          {tab === 'stats' ? (
            <>
              <table className="player-card__table">
                <thead>
                  <tr>
                    <th scope="col">Format</th>
                    <th scope="col">Rating</th>
                    <th scope="col">Peak</th>
                    <th scope="col">Games</th>
                    <th scope="col">Streak</th>
                  </tr>
                </thead>
                <tbody>
                  {cards.map((card) => (
                    <tr key={card.category}>
                      <th scope="row">{CATEGORY_LABEL[card.category]}</th>
                      <td>{card.rating === null ? '—' : card.rating.toFixed(0)}</td>
                      <td>{card.peak === null ? '—' : card.peak.toFixed(0)}</td>
                      <td>{self ? card.played : '—'}</td>
                      <td>{self ? card.streak : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {self ? (
                <div className="player-card__record">
                  <div>
                    <strong>{record.wins}</strong>
                    <span>Wins</span>
                  </div>
                  <div>
                    <strong>{record.draws}</strong>
                    <span>Draws</span>
                  </div>
                  <div>
                    <strong>{record.losses}</strong>
                    <span>Losses</span>
                  </div>
                  <div>
                    <strong>
                      {record.total ? Math.round((record.wins / record.total) * 100) : 0}%
                    </strong>
                    <span>Score</span>
                  </div>
                </div>
              ) : (
                <p className="player-card__hint">
                  Win counts, peaks and streaks are private. Only the rating, its last move
                  and the trend are published.
                </p>
              )}
            </>
          ) : null}
        </div>

        {notice ? (
          <p className="player-card__notice" role="status">
            {notice}
          </p>
        ) : null}
      </section>
    </div>
  );
}

export default PlayerCard;
