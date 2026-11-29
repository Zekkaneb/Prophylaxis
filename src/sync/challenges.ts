import { supabase, syncConfigured } from './client.ts';
import { ONLINE_SETUP_MISSING, currentUserId, readableBackendError } from './profiles.ts';

/**
 * Challenges between friends.
 *
 * The row is a knock on the door: the challenger already sits in a room and the
 * row carries its code, so accepting is "join this room" and nothing else. A
 * challenge older than a few minutes is treated as gone — the challenger has
 * long since left the lobby.
 */

export interface Challenge {
  id: string;
  code: string;
  from_user: string;
  to_user: string;
  control: string;
  created_at: string;
}

/** Challenges expire quietly; the lobby they point at does not wait forever. */
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;

export async function listIncomingChallenges(): Promise<{
  challenges: Challenge[];
  error: string | null;
}> {
  if (!syncConfigured || !supabase) return { challenges: [], error: ONLINE_SETUP_MISSING };
  const me = await currentUserId();
  if (!me) return { challenges: [], error: null };

  try {
    const { data, error } = await supabase
      .from('friend_challenges')
      .select('id, code, from_user, to_user, control, created_at')
      .eq('to_user', me)
      .order('created_at', { ascending: false })
      .limit(5);

    if (error) return { challenges: [], error: readableBackendError(error.message) };

    const fresh = ((data ?? []) as Challenge[]).filter(
      (row) => Date.now() - new Date(row.created_at).getTime() < CHALLENGE_TTL_MS,
    );
    return { challenges: fresh, error: null };
  } catch {
    return { challenges: [], error: ONLINE_SETUP_MISSING };
  }
}

/** Sends `toUser` a room code; the caller has already opened that room. */
export async function sendChallenge(
  toUser: string,
  code: string,
  control: string,
): Promise<string | null> {
  if (!syncConfigured || !supabase) return ONLINE_SETUP_MISSING;
  const me = await currentUserId();
  if (!me) return 'Sign in to challenge a friend.';

  try {
    /* One live invitation per pair: a second challenge replaces the first, so
       the friend never has to guess which room is the real one. */
    await supabase.from('friend_challenges').delete().eq('from_user', me).eq('to_user', toUser);

    const { error } = await supabase.from('friend_challenges').insert({
      from_user: me,
      to_user: toUser,
      code,
      control,
    });
    return error ? readableBackendError(error.message) : null;
  } catch {
    return ONLINE_SETUP_MISSING;
  }
}

export async function clearChallenge(id: string): Promise<void> {
  if (!syncConfigured || !supabase) return;
  try {
    await supabase.from('friend_challenges').delete().eq('id', id);
  } catch {
    /* declining is best effort; the row expires on its own */
  }
}

/** Removes every invitation this player sent, once their room is no longer new. */
export async function clearSentChallenges(): Promise<void> {
  if (!syncConfigured || !supabase) return;
  const me = await currentUserId();
  if (!me) return;
  try {
    await supabase.from('friend_challenges').delete().eq('from_user', me);
  } catch {
    /* best effort */
  }
}
