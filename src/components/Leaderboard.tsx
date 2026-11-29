import { useCallback, useEffect, useState } from 'react';
import { syncConfigured } from '../sync/client.ts';
import {
  LEADERBOARD_CATEGORIES,
  LEADERBOARD_DEFAULT,
  LEADERBOARD_LABEL,
  loadLeaderboard,
  type LeaderboardCategory,
  type LeaderboardResult,
  type LeaderboardRow,
} from '../sync/leaderboard.ts';
import { AvatarImage } from './AvatarImage';
import Flag from './Flag';
import PlayerCard from './PlayerCard';
import { LoadingPanel } from './Progress';
import './Leaderboard.css';

/**
 * Ranked players, one row each, filtered by time control.
 *
 * The table reads like a tournament crosstable: rank (with the move it made
 * since this browser last looked), the player's face and name, their flag, the
 * rating, the change their last rated game produced, and the shape of their
 * recent ratings. Rapid opens because it is the format most players have a
 * rating in.
 *
 * Movement is measured against a snapshot kept in this browser, not the server:
 * there is no historical rank table, and comparing with "the board I saw last
 * time" is both honest and free.
 */

const MEDALS: Record<number, string> = { 1: '1st', 2: '2nd', 3: '3rd' };

const SNAPSHOT_KEY = 'chess-trainer.leaderboard.ranks.v1';

type Snapshots = Record<string, Record<string, number>>;

function readSnapshots(): Snapshots {
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY);
    return raw ? (JSON.parse(raw) as Snapshots) : {};
  } catch {
    return {};
  }
}

function writeSnapshot(category: LeaderboardCategory, rows: LeaderboardRow[]): void {
  const all = readSnapshots();
  all[category] = Object.fromEntries(rows.map((row, index) => [row.user_id, index + 1]));
  try {
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(all));
  } catch {
    /* private mode: the board still works, it just shows no movement */
  }
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2);
  return parts.map((part) => part[0]?.toUpperCase() ?? '').join('') || '?';
}

/** ▲ green for a gain, ▼ red for a loss, a dash when the row is new. */
function Delta({ value }: { value: number | null }) {
  if (value === null || value === 0) {
    return (
      <span className="leaderboard__delta is-flat" aria-label="No recent change">
        –
      </span>
    );
  }
  const up = value > 0;
  return (
    <span className={`leaderboard__delta ${up ? 'is-up' : 'is-down'}`}>
      <span className="leaderboard__arrow" aria-hidden="true">
        {up ? '▲' : '▼'}
      </span>
      <span aria-label={`${up ? 'Up' : 'Down'} ${Math.abs(value)}`}>
        {Math.abs(value).toFixed(1)}
      </span>
    </span>
  );
}

/** Small sparkline of a player's recent ratings in this category. */
function Trend({ points }: { points: number[] }) {
  if (points.length < 2) {
    return <span className="leaderboard__trend is-empty" aria-hidden="true" />;
  }
  const width = 76;
  const height = 22;
  const pad = 2;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const path = points
    .map((point, index) => {
      const x = pad + (index / (points.length - 1)) * (width - pad * 2);
      const y = height - pad - ((point - min) / span) * (height - pad * 2);
      return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(' ');
  const up = points[points.length - 1] >= points[0];
  return (
    <svg
      className={`leaderboard__trend ${up ? 'is-up' : 'is-down'}`}
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      role="img"
      aria-label={`Trend: ${up ? 'up' : 'down'} from ${points[0]} to ${points[points.length - 1]}`}
    >
      <path d={path} />
    </svg>
  );
}

export default function Leaderboard() {
  const [category, setCategory] = useState<LeaderboardCategory>(LEADERBOARD_DEFAULT);
  const [result, setResult] = useState<LeaderboardResult | null>(null);
  const [moves, setMoves] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  /* The row whose profile is open; `self` reads this device's own card. */
  const [openProfile, setOpenProfile] = useState<{ userId: string; self: boolean } | null>(null);

  const load = useCallback(async (next: LeaderboardCategory) => {
    setLoading(true);
    const loaded = await loadLeaderboard(next);
    setResult(loaded);

    /* Compare with the snapshot taken the last time this category was opened,
       then become that snapshot for the next visit. */
    const previous = readSnapshots()[next] ?? {};
    const movement: Record<string, number> = {};
    loaded.rows.forEach((row, index) => {
      const before = previous[row.user_id];
      if (before) movement[row.user_id] = before - (index + 1);
    });
    setMoves(movement);
    if (loaded.rows.length) writeSnapshot(next, loaded.rows);

    setLoading(false);
  }, []);

  useEffect(() => {
    void load(category);
  }, [load, category]);

  if (!syncConfigured) {
    return (
      <div className="leaderboard leaderboard--empty">
        <p>
          The global leaderboard needs online play. Run the Supabase migrations in the
          project&rsquo;s <code>supabase/migrations</code> folder and reload — until then there is
          no server to rank players on.
        </p>
      </div>
    );
  }

  const filters = (
    <div className="leaderboard__filters" role="tablist" aria-label="Rating category">
      {LEADERBOARD_CATEGORIES.map((entry) => (
        <button
          key={entry}
          type="button"
          role="tab"
          aria-selected={category === entry}
          className={`leaderboard__filter${category === entry ? ' is-active' : ''}`}
          onClick={() => setCategory(entry)}
        >
          {LEADERBOARD_LABEL[entry]}
        </button>
      ))}
    </div>
  );

  const refresh = (
    <button
      type="button"
      className="leaderboard__retry"
      onClick={() => void load(category)}
      aria-label="Refresh the leaderboard"
    >
      Refresh
    </button>
  );

  const frame = (body: React.ReactNode) => (
    <div className="leaderboard">
      <div className="leaderboard__bar">
        {filters}
        {refresh}
      </div>
      {body}
    </div>
  );

  if (loading && !result) {
    return frame(
      <div className="leaderboard--empty">
        <LoadingPanel compact title="Fetching the leaderboard" />
      </div>,
    );
  }

  if (!result?.me) {
    return frame(
      <div className="leaderboard--empty">
        <p>
          Sign in from the account menu to see where you stand. The board ranks every
          published player by their {LEADERBOARD_LABEL[category].toLowerCase()} rating.
        </p>
      </div>,
    );
  }

  if (result.error) {
    return frame(
      <div className="leaderboard--empty">
        <p>{result.error}</p>
        <button type="button" className="leaderboard__retry" onClick={() => void load(category)}>
          Try again
        </button>
      </div>,
    );
  }

  return frame(
    <>
      <p className="leaderboard__note">
        {LEADERBOARD_LABEL[category]} · {result.rows.length} ranked
        {result.myRank ? (
          <>
            {' '}
            · you are <strong>#{result.myRank}</strong>
          </>
        ) : null}
      </p>

      <div className="leaderboard__head" aria-hidden="true">
        <span>#</span>
        <span>Player</span>
        <span className="leaderboard__head-right">Rating</span>
        <span className="leaderboard__head-right">Delta</span>
        <span className="leaderboard__head-right">Trend</span>
      </div>

      {result.rows.length === 0 ? (
        <p className="leaderboard__empty-line">
          Nobody has a {LEADERBOARD_LABEL[category].toLowerCase()} rating yet — finish one
          online game in that format and you will be the first.
        </p>
      ) : (
        <ol className="leaderboard__list">
          {result.rows.map((row, index) => {
            const rank = index + 1;
            const isMe = row.user_id === result.me;
            const move = moves[row.user_id] ?? 0;
            return (
              <li
                key={row.user_id}
                className={`leaderboard__row${isMe ? ' is-me' : ''}${
                  rank <= 3 ? ' is-podium' : ''
                }`}
              >
                {/* The whole row opens the profile; the overlay keeps the
                    crosstable's grid untouched. */}
                <button
                  type="button"
                  className="leaderboard__hit"
                  aria-label={`View ${row.display_name}'s profile`}
                  onClick={() => setOpenProfile({ userId: row.user_id, self: isMe })}
                />
                <span className="leaderboard__rank">
                  <span aria-label={`Rank ${rank}`}>{MEDALS[rank] ?? rank}</span>
                  {move !== 0 ? (
                    <span
                      className={`leaderboard__move ${move > 0 ? 'is-up' : 'is-down'}`}
                      title={`${Math.abs(move)} place${Math.abs(move) === 1 ? '' : 's'} ${
                        move > 0 ? 'up' : 'down'
                      } since your last visit`}
                    >
                      {move > 0 ? '↑' : '↓'}
                      {Math.abs(move)}
                    </span>
                  ) : null}
                </span>

                <span className="leaderboard__name">
                  <AvatarImage
                    src={row.avatar}
                    className="leaderboard__avatar"
                    fallback={
                      <span
                        className="leaderboard__avatar leaderboard__avatar--initials"
                        aria-hidden="true"
                      >
                        {initials(row.display_name)}
                      </span>
                    }
                  />
                  <span className="leaderboard__name-text">{row.display_name}</span>
                  <Flag code={row.country} size="sm" className="leaderboard__flag" />
                  {isMe ? <span className="leaderboard__you">You</span> : null}
                </span>

                <span className="leaderboard__elo">{row.rating.toFixed(0)}</span>
                <Delta value={row.delta} />
                <Trend points={row.history} />
              </li>
            );
          })}
        </ol>
      )}

      {result.myRank && !result.rows.some((row) => row.user_id === result.me) ? (
        <p className="leaderboard__mine">
          You are <strong>#{result.myRank}</strong> at {LEADERBOARD_LABEL[category].toLowerCase()},
          outside this list until your rating rises.
        </p>
      ) : null}

      {openProfile ? (
        <PlayerCard
          userId={openProfile.self ? undefined : openProfile.userId}
          self={openProfile.self}
          relation="none"
          online={false}
          onClose={() => setOpenProfile(null)}
        />
      ) : null}
    </>,
  );
}
