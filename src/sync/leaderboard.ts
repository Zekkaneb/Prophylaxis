import { supabase, syncConfigured } from './client.ts';
import { ONLINE_SETUP_MISSING, currentUserId, readableBackendError } from './profiles.ts';
import { RATING_CATEGORIES, type RatingCategory } from '../play/customRating.ts';

/**
 * The global leaderboard: every published profile, ordered by one time control.
 *
 * `profiles` is readable by any signed-in player (migration 0007), and the four
 * category columns arrive in migration 0010. A player with no rating in the
 * chosen category is left out of that board rather than ranked at zero.
 */

export type LeaderboardCategory = RatingCategory;

export const LEADERBOARD_DEFAULT: LeaderboardCategory = 'rapid';

export const LEADERBOARD_CATEGORIES: readonly LeaderboardCategory[] = RATING_CATEGORIES;

export const LEADERBOARD_LABEL: Record<LeaderboardCategory, string> = {
  bullet: 'Bullet',
  blitz: 'Blitz',
  rapid: 'Rapid',
  classical: 'Classical',
};

export interface LeaderboardRow {
  user_id: string;
  display_name: string;
  country: string | null;
  /** The player's picture, a data URL; null when they have not set one. */
  avatar: string | null;
  rating: number;
  /** The last move this rating took; null when the server has no delta yet. */
  delta: number | null;
  /** Recent ratings in this category, oldest first, for the trend line. */
  history: number[];
}

export interface LeaderboardResult {
  rows: LeaderboardRow[];
  /** The signed-in player, when there is one. */
  me: string | null;
  /** This player's position in the chosen category, inside the list or not. */
  myRank: number | null;
  error: string | null;
}

export const LEADERBOARD_LIMIT = 50;

interface RawRow {
  user_id: string;
  display_name: string;
  country: string | null;
  [column: string]: unknown;
}

export async function loadLeaderboard(
  category: LeaderboardCategory = LEADERBOARD_DEFAULT,
  limit = LEADERBOARD_LIMIT,
): Promise<LeaderboardResult> {
  if (!syncConfigured || !supabase) {
    return { rows: [], me: null, myRank: null, error: null };
  }
  const me = await currentUserId();
  if (!me) return { rows: [], me: null, myRank: null, error: null };

  try {
    const { data, error } = await supabase
      .from('profiles')
      .select(
        `user_id, display_name, country, avatar, ${category}, ${category}_delta, ${category}_history`,
      )
      .not(category, 'is', null)
      .order(category, { ascending: false })
      .order('display_name', { ascending: true })
      .limit(limit);

    if (error) {
      return { rows: [], me, myRank: null, error: readableBackendError(error.message) };
    }

    const rows: LeaderboardRow[] = ((data ?? []) as RawRow[]).map((row) => ({
      user_id: row.user_id,
      display_name: row.display_name,
      country: row.country,
      avatar: typeof row.avatar === 'string' ? row.avatar : null,
      rating: Number(row[category] ?? 0),
      delta: typeof row[`${category}_delta`] === 'number' ? Number(row[`${category}_delta`]) : null,
      history: Array.isArray(row[`${category}_history`])
        ? (row[`${category}_history`] as unknown[])
            .map((point) => Number(point))
            .filter((point) => Number.isFinite(point))
        : [],
    }));

    const visible = rows.findIndex((row) => row.user_id === me);
    if (visible >= 0) return { rows, me, myRank: visible + 1, error: null };

    /* Outside the top of the table (or no rating in this category yet): ask
       where this player stands instead of showing a list they are not on. */
    const mine = await supabase
      .from('profiles')
      .select(`user_id, ${category}`)
      .eq('user_id', me)
      .maybeSingle();
    const myRating = Number((mine.data as RawRow | null)?.[category] ?? 0);
    if (!myRating) return { rows, me, myRank: null, error: null };

    const ahead = await supabase
      .from('profiles')
      .select('user_id', { count: 'exact', head: true })
      .gt(category, myRating);
    return {
      rows,
      me,
      myRank: typeof ahead.count === 'number' ? ahead.count + 1 : null,
      error: null,
    };
  } catch {
    return { rows: [], me, myRank: null, error: ONLINE_SETUP_MISSING };
  }
}
