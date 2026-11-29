import { useCallback, useEffect, useState } from 'react';
import { syncConfigured } from '../sync/client.ts';
import { loadLeaderboard, type LeaderboardResult } from '../sync/leaderboard.ts';
import './Leaderboard.css';

/**
 * Ranked players, one row each.
 *
 * Every name here is a published profile — the row a signed-in player's account
 * writes whenever their rating changes — so the board is global by construction
 * and needs no server job to maintain it.
 */

const MEDALS: Record<number, string> = { 1: '1st', 2: '2nd', 3: '3rd' };

export default function Leaderboard() {
  const [result, setResult] = useState<LeaderboardResult | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setResult(await loadLeaderboard());
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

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

  if (loading) {
    return (
      <div className="leaderboard leaderboard--empty" role="status">
        <p>Loading the board…</p>
      </div>
    );
  }

  if (!result?.me) {
    return (
      <div className="leaderboard leaderboard--empty">
        <p>
          Sign in from the account menu to see where you stand. The board ranks every
          published player by rating.
        </p>
      </div>
    );
  }

  if (result.error) {
    return (
      <div className="leaderboard leaderboard--empty">
        <p>{result.error}</p>
        <button type="button" className="leaderboard__retry" onClick={() => void load()}>
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="leaderboard">
      <div className="leaderboard__bar">
        <p className="leaderboard__note">
          Top {result.rows.length || 0}
          {result.myRank ? (
            <>
              {' '}
              · you are <strong>#{result.myRank}</strong>
            </>
          ) : null}
        </p>
        <button
          type="button"
          className="leaderboard__retry"
          onClick={() => void load()}
          aria-label="Refresh the leaderboard"
        >
          Refresh
        </button>
      </div>

      {result.rows.length === 0 ? (
        <p className="leaderboard__empty-line">
          Nobody has published a rating yet — play an online game and you will be the first.
        </p>
      ) : (
        <ol className="leaderboard__list">
          {result.rows.map((row, index) => {
            const rank = index + 1;
            const isMe = row.user_id === result.me;
            return (
              <li
                key={row.user_id}
                className={`leaderboard__row${isMe ? ' is-me' : ''}${
                  rank <= 3 ? ' is-podium' : ''
                }`}
              >
                <span className="leaderboard__rank" aria-label={`Rank ${rank}`}>
                  {MEDALS[rank] ?? rank}
                </span>
                <span className="leaderboard__name">
                  {row.display_name}
                  {isMe ? <span className="leaderboard__you">You</span> : null}
                </span>
                {row.country ? (
                  <span className="leaderboard__flag">{row.country.toUpperCase()}</span>
                ) : (
                  <span className="leaderboard__flag" aria-hidden="true" />
                )}
                <span className="leaderboard__elo">{row.elo}</span>
              </li>
            );
          })}
        </ol>
      )}

      {result.myRank && !result.rows.some((row) => row.user_id === result.me) ? (
        <p className="leaderboard__mine">
          You are <strong>#{result.myRank}</strong>, outside this list until your rating rises.
        </p>
      ) : null}
    </div>
  );
}
