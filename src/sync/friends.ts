import { supabase, syncConfigured } from './client.ts';
import { ONLINE_SETUP_MISSING, currentUserId, readableBackendError } from './profiles.ts';

/**
 * Friendships: one row per pair, asked by one side and answered by the other.
 *
 * The row is the whole state — no second table of memberships — so "unfriend"
 * and "decline" are the same delete, and the addressee alone can accept.
 */

export type FriendshipStatus = 'pending' | 'accepted';

export interface Friendship {
  id: string;
  requester: string;
  addressee: string;
  status: FriendshipStatus;
  created_at: string;
}

export interface FriendLists {
  me: string;
  /** Friends who accepted, whoever asked. */
  friends: Friendship[];
  /** Requests waiting for me. */
  incoming: Friendship[];
  /** Requests I sent that nobody answered yet. */
  outgoing: Friendship[];
}

export async function loadFriendships(): Promise<{
  lists: FriendLists | null;
  error: string | null;
}> {
  if (!syncConfigured || !supabase) return { lists: null, error: ONLINE_SETUP_MISSING };

  const me = await currentUserId();
  if (!me) return { lists: null, error: null };

  let rows: Friendship[] = [];
  try {
    const { data, error } = await supabase
      .from('friendships')
      .select('id, requester, addressee, status, created_at')
      .order('created_at', { ascending: false });
    if (error) return { lists: null, error: readableBackendError(error.message) };
    rows = (data ?? []) as Friendship[];
  } catch {
    return { lists: null, error: ONLINE_SETUP_MISSING };
  }
  return {
    lists: {
      me,
      friends: rows.filter((row) => row.status === 'accepted'),
      incoming: rows.filter((row) => row.status === 'pending' && row.addressee === me),
      outgoing: rows.filter((row) => row.status === 'pending' && row.requester === me),
    },
    error: null,
  };
}

export async function sendFriendRequest(userId: string): Promise<string | null> {
  if (!syncConfigured || !supabase) return ONLINE_SETUP_MISSING;
  const me = await currentUserId();
  if (!me) return 'Sign in to add a friend.';
  if (me === userId) return 'That is you.';

  const { error } = await supabase
    .from('friendships')
    .insert({ requester: me, addressee: userId, status: 'pending' });

  if (!error) return null;
  /* 23505: the pair already has a row, in one direction or the other. */
  if (error.code === '23505') return 'There is already a request between you two.';
  return readableBackendError(error.message);
}

export async function respondToRequest(
  id: string,
  accept: boolean,
): Promise<string | null> {
  if (!syncConfigured || !supabase) return ONLINE_SETUP_MISSING;

  if (!accept) {
    const { error } = await supabase.from('friendships').delete().eq('id', id);
    return error ? readableBackendError(error.message) : null;
  }

  /* `friendships` has no UPDATE grant any more (migration 0013): the answer is
     "accept my pending request", checked server-side against the addressee. */
  const { error } = await supabase.rpc('accept_friend_request', { p_id: id });

  return error ? readableBackendError(error.message) : null;
}

/** Unfriending is the same delete either side may perform. */
export async function removeFriendship(id: string): Promise<string | null> {
  if (!syncConfigured || !supabase) return ONLINE_SETUP_MISSING;
  const { error } = await supabase.from('friendships').delete().eq('id', id);
  return error ? readableBackendError(error.message) : null;
}

/** The other account in a friendship row, from this player's point of view. */
export function friendUserId(row: Friendship, me: string): string {
  return row.requester === me ? row.addressee : row.requester;
}
