import { playerDisplayName, type PlayerProfile } from '../profile/playerProfile.ts';
import { supabase, syncConfigured } from './client.ts';
import { loadRatings } from '../play/ratingStore.ts';

/**
 * The public half of a player: name, rating and flag.
 *
 * `auth.users.user_metadata` is unreadable to anyone but its owner, so a name a
 * stranger can search for and a flag an opponent can see need a table of their
 * own. One row per account, written only by its owner, readable by everyone
 * signed in.
 */

export interface PublicProfile {
  user_id: string;
  display_name: string;
  elo: number;
  country: string | null;
}

export const ONLINE_SETUP_MISSING =
  'Online play is not installed on this account yet. Run the SQL files in supabase/migrations (0007 onward) in the Supabase SQL editor, then reload.';

/** Missing table, missing function, or a stale PostgREST schema cache. */
export function readableBackendError(message: string): string {
  /* RLS narrows access; the table grants are what allow it at all. A project
     whose tables were made by a role outside its default privileges answers
     every request with this. */
  if (/permission denied/i.test(message)) {
    return 'The database has not granted the online tables to signed-in players yet. Run supabase/migrations/0008_online_play_grants.sql in the Supabase SQL editor, then reload.';
  }
  if (
    /schema cache/i.test(message) ||
    /relation .* does not exist/i.test(message) ||
    /does not exist/i.test(message) ||
    /find_match|cancel_match/i.test(message)
  ) {
    return ONLINE_SETUP_MISSING;
  }
  return message;
}

export async function currentUserId(): Promise<string | null> {
  if (!syncConfigured || !supabase) return null;
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.user.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Mirrors the local profile into its public row.
 *
 * Best effort: a player who never opens a friends or online screen should not
 * be shown an error about a table they have not used yet.
 *
 * The four category ratings travel with the name and flag: the leaderboard
 * filters by time control, and the row is the only place it can read them.
 */
export async function publishPublicProfile(profile: PlayerProfile): Promise<string | null> {
  if (!syncConfigured || !supabase) return null;
  const userId = await currentUserId();
  if (!userId) return null;

  try {
    const ratings = await loadRatings();
    const { error } = await supabase.from('profiles').upsert(
      {
        user_id: userId,
        display_name: playerDisplayName(profile),
        elo: profile.elo,
        country: profile.country ?? null,
        bullet: ratings.bullet?.rating ?? null,
        blitz: ratings.blitz?.rating ?? null,
        rapid: ratings.rapid?.rating ?? null,
        classical: ratings.classical?.rating ?? null,
        bullet_delta: ratings.bullet?.last_delta ?? null,
        blitz_delta: ratings.blitz?.last_delta ?? null,
        rapid_delta: ratings.rapid?.last_delta ?? null,
        classical_delta: ratings.classical?.last_delta ?? null,
        /* The picture and the trend the ranked row draws. Published from the
           same local rows, so the board never shows a stale shape. */
        avatar: profile.avatar ?? null,
        bullet_history: ratings.bullet?.history ?? null,
        blitz_history: ratings.blitz?.history ?? null,
        rapid_history: ratings.rapid?.history ?? null,
        classical_history: ratings.classical?.history ?? null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' },
    );
    return error ? readableBackendError(error.message) : null;
  } catch {
    return ONLINE_SETUP_MISSING;
  }
}

/** Name search for adding a friend; the caller already knows who they are. */
export async function searchPlayers(
  term: string,
  excludeId: string | null,
): Promise<{ rows: PublicProfile[]; error: string | null }> {
  if (!syncConfigured || !supabase) {
    return { rows: [], error: ONLINE_SETUP_MISSING };
  }
  const query = term.replace(/[%_]/g, '').trim();
  if (query.length < 2) return { rows: [], error: null };

  let request = supabase
    .from('profiles')
    .select('user_id, display_name, elo, country')
    .ilike('display_name', `%${query}%`)
    .order('display_name')
    .limit(8);

  if (excludeId) request = request.neq('user_id', excludeId);

  try {
    const { data, error } = await request;
    if (error) return { rows: [], error: readableBackendError(error.message) };
    return { rows: (data ?? []) as PublicProfile[], error: null };
  } catch {
    return { rows: [], error: ONLINE_SETUP_MISSING };
  }
}

/**
 * When a player's public row first appeared — the "joined" date on their card.
 *
 * Read on its own, and never in the same request as the name: `created_at`
 * only exists after migration 0009, and in PostgREST a column the table does
 * not have fails the whole request. Losing a date is cheap; losing every name
 * in the friends list is not.
 */
export async function profileJoinedAt(userId: string): Promise<string | null> {
  if (!syncConfigured || !supabase) return null;
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('created_at')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) return null;
    return (data as { created_at?: string | null } | null)?.created_at ?? null;
  } catch {
    return null;
  }
}

/** One round trip for a list of ids, keyed for lookup. */
export async function profilesByIds(ids: string[]): Promise<Map<string, PublicProfile>> {
  const unique = [...new Set(ids)].filter(Boolean);
  const map = new Map<string, PublicProfile>();
  if (!syncConfigured || !supabase || unique.length === 0) return map;

  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('user_id, display_name, elo, country')
      .in('user_id', unique);

    if (error) return map;
    for (const row of (data ?? []) as PublicProfile[]) map.set(row.user_id, row);
  } catch {
    /* a name lookup is cosmetic: the list still renders with "Player" */
  }
  return map;
}
