import {
  loadPlayerProfile,
  playerDisplayName,
  type PlayerProfile,
} from '../profile/playerProfile.ts';
import { updatePlayerProfile } from '../profile/usePlayerProfile.ts';
import { uploadAvatar } from '../profile/avatar.ts';
import { supabase, syncConfigured } from './client.ts';
import { RATING_CATEGORIES, type RatingCategory } from '../play/customRating.ts';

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
  'Online play is not installed on this account yet. Run the SQL files in supabase/migrations (0013 onward) in the Supabase SQL editor, then reload.';

/** Missing table, missing function, or a stale PostgREST schema cache. */
export function readableBackendError(message: string): string {
  /* RLS narrows access; the table grants are what allow it at all. A project
     whose tables were made by a role outside its default privileges answers
     every request with this. */
  if (/permission denied/i.test(message)) {
    return 'The database has not granted the online tables to signed-in players yet. Run supabase/migrations/0008_online_play_grants.sql and 0013_harden_profiles_and_sync.sql in the Supabase SQL editor, then reload.';
  }
  if (
    /schema cache/i.test(message) ||
    /relation .* does not exist/i.test(message) ||
    /does not exist/i.test(message) ||
    /find_match|cancel_match|publish_profile|accept_friend_request|create_game|join_game/i.test(
      message,
    )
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
 * The row itself is no longer writable by a client (migration 0013):
 * `publish_profile` takes the name, flag and picture, and copies every rating
 * from `player_ratings`, which only the game server writes. That is why no
 * rating is passed here — a request body can no longer be the source of a
 * number on the leaderboard.
 *
 * The picture is uploaded first. It is a 256px JPEG data URL in the local
 * profile; the `upload-avatar` function stores it in the `avatars` bucket and
 * answers with the CDN URL this row holds instead. That URL is then kept in the
 * local profile too: a `data:` picture never leaves the device (the match queue
 * caps an identity at 4 KB and must not carry image bytes), so the device has
 * to remember the URL or the player's face would never reach an opponent.
 *
 * Best effort: a player who never opens a friends or online screen should not
 * be shown an error about a table they have not used yet.
 */
export async function publishPublicProfile(profile: PlayerProfile): Promise<string | null> {
  if (!syncConfigured || !supabase) return null;
  const userId = await currentUserId();
  if (!userId) return null;

  try {
    const avatar = profile.avatar ? await uploadAvatar(profile.avatar) : null;
    const { error } = await supabase.rpc('publish_profile', {
      p_display_name: playerDisplayName(profile),
      p_country: profile.country ?? null,
      p_avatar: avatar,
    });
    if (error) return readableBackendError(error.message);

    /* Adopt the URL only after the row accepted it, so a failed publish cannot
       leave the device pointing at a picture the server does not have. It is
       written onto the profile in storage, not onto the snapshot this call was
       given: a name or flag edited while the upload was in flight belongs to a
       newer state and must not be reverted by the publish that started first.
       The picture has to be the crop that was just uploaded, so a photo removed
       or replaced in the meantime is left alone too. */
    if (avatar && avatar !== profile.avatar) {
      const current = loadPlayerProfile();
      if (current.avatar === profile.avatar) {
        updatePlayerProfile({ ...current, avatar });
      }
    }
    return null;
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

/** One category as another player publishes it: the number, its last move, its trend. */
export interface PublicRating {
  rating: number;
  delta: number | null;
  history: number[];
}

export interface PublicProfileDetail {
  /** The picture the board draws; null when they have not set one. */
  avatar: string | null;
  ratings: Partial<Record<RatingCategory, PublicRating>>;
}

/**
 * The rest of a public row: picture, four category ratings and their trends.
 *
 * Read separately from the name lookup on purpose. These columns arrived in
 * migrations 0011 and 0012, and PostgREST fails the whole request when one
 * named column is missing — losing a trend is cheap, losing every name in the
 * friends list is not.
 */
export async function loadPublicDetail(userId: string): Promise<PublicProfileDetail | null> {
  if (!syncConfigured || !supabase) return null;
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select(
        'avatar, bullet, bullet_delta, bullet_history, blitz, blitz_delta, blitz_history, rapid, rapid_delta, rapid_history, classical, classical_delta, classical_history',
      )
      .eq('user_id', userId)
      .maybeSingle();
    if (error || !data) return null;

    const row = data as Record<string, unknown>;
    const ratings: PublicProfileDetail['ratings'] = {};
    for (const category of RATING_CATEGORIES) {
      const rating = row[category];
      if (typeof rating !== 'number') continue;
      const delta = row[`${category}_delta`];
      const history = row[`${category}_history`];
      ratings[category] = {
        rating,
        delta: typeof delta === 'number' ? delta : null,
        history: Array.isArray(history)
          ? history.map((point) => Number(point)).filter((point) => Number.isFinite(point))
          : [],
      };
    }
    return {
      avatar: typeof row.avatar === 'string' ? row.avatar : null,
      ratings,
    };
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
