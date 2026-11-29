import { supabase, syncConfigured } from './client.ts';
import { ONLINE_SETUP_MISSING, currentUserId, readableBackendError } from './profiles.ts';

/**
 * The global leaderboard: every published profile, highest rating first.
 *
 * `profiles` is readable by any signed-in player (migration 0007), so this is
 * one ordered select and no new table. Ratings are the local profile's own,
 * mirrored into `profiles` whenever they change.
 */

export interface LeaderboardRow {
  user_id: string;
  display_name: string;
  elo: number;
  country: string | null;
}

export interface LeaderboardResult {
  rows: LeaderboardRow[];
  /** The signed-in player, when there is one. */
  me: string | null;
  /** This player's position, even when it is outside the visible rows. */
  myRank: number | null;
  error: string | null;
}

export const LEADERBOARD_LIMIT = 50;

export async function loadLeaderboard(limit = LEADERBOARD_LIMIT): Promise<LeaderboardResult> {
  if (!syncConfigured || !supabase) {
    return { rows: [], me: null, myRank: null, error: null };
  }
  const me = await currentUserId();
  if (!me) return { rows: [], me: null, myRank: null, error: null };

  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('user_id, display_name, elo, country')
      .order('elo', { ascending: false })
      .order('display_name', { ascending: true })
      .limit(limit);

    if (error) {
      return { rows: [], me, myRank: null, error: readableBackendError(error.message) };
    }

    const rows = (data ?? []) as LeaderboardRow[];
    const visible = rows.findIndex((row) => row.user_id === me);
    if (visible >= 0) return { rows, me, myRank: visible + 1, error: null };

    /* Outside the top of the table (or not published yet): ask where this
       player stands instead of silently showing a list they are not on. */
    const mine = await supabase
      .from('profiles')
      .select('user_id, elo')
      .eq('user_id', me)
      .maybeSingle();
    const myElo = (mine.data as { elo?: number } | null)?.elo;
    if (typeof myElo !== 'number') return { rows, me, myRank: null, error: null };

    const ahead = await supabase
      .from('profiles')
      .select('user_id', { count: 'exact', head: true })
      .gt('elo', myElo);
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
