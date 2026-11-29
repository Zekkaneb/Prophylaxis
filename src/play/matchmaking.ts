import { supabase, syncConfigured } from '../sync/client.ts';

/**
 * Quick-pair matchmaking.
 *
 * The pairing happens in one Postgres function (`find_match`): it claims the
 * longest-waiting player on the same clock or queues this one, and returns the
 * room code both sides then meet in. The client never sees another player's
 * queue row, and two arrivals cannot claim the same opponent.
 *
 * The waiting player is the host, because their room channel is already open —
 * the guest joining it is what makes presence appear on both sides.
 */

export interface MatchIdentity {
  name: string;
  elo: number;
  country: string | null;
  avatar?: string;
  title?: string | null;
}

/**
 * The only picture allowed to leave this device.
 *
 * On the device `profile.avatar` is a `data:` URL. It must stay there:
 * `match_queue.identity` is capped at 4 KB (migration 0013) exactly so the
 * queue cannot be used to park image bytes, and the other player cannot fetch
 * a `data:` URL from anywhere but the payload carrying it. What may travel is
 * the bucket URL `publish_profile` stores; anything else is dropped and the
 * other seat shows initials until the picture has been published.
 */
export function shareableAvatar(avatar?: string | null): string | undefined {
  return typeof avatar === 'string' && avatar.startsWith('https://') ? avatar : undefined;
}

export interface FoundMatch {
  role: 'host' | 'guest';
  code: string;
  /** The waiting player's identity, when this client was the one who matched. */
  opponent: MatchIdentity | null;
}

export interface MatchResult {
  match: FoundMatch | null;
  error: string | null;
}

export const MATCHMAKING_NOT_INSTALLED =
  'Quick pair is not installed on this account yet. Run supabase/migrations/0007_online_play.sql in the Supabase SQL editor, then try again.';

/** PostgREST says "could not find the function" when the migration is missing. */
function readableError(message: string): string {
  if (/requires an authenticated user/i.test(message)) {
    return 'Quick pair needs an account, so the other player can be seated against your name. Sign in from the account menu, then search again.';
  }
  if (/find_match|cancel_match|schema cache/i.test(message)) {
    return MATCHMAKING_NOT_INSTALLED;
  }
  return message;
}

function identityFrom(value: unknown): MatchIdentity | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (typeof record.name !== 'string') return null;
  const elo = Number(record.elo);
  return {
    name: record.name.slice(0, 40) || 'Player',
    elo: Number.isFinite(elo) ? Math.round(elo) : 0,
    country: typeof record.country === 'string' ? record.country : null,
    avatar: typeof record.avatar === 'string' ? record.avatar : undefined,
    title: typeof record.title === 'string' ? record.title : null,
  };
}

export async function findMatch(
  controlId: string,
  identity: MatchIdentity,
): Promise<MatchResult> {
  if (!syncConfigured || !supabase) {
    return {
      match: null,
      error: 'Online play needs the app’s hosted backend, which this build does not have.',
    };
  }

  let response: { data: unknown; error: { message: string } | null };
  try {
    response = await supabase.rpc('find_match', {
      p_control: controlId,
      p_identity: identity,
    });
  } catch {
    /* A gateway error (no route, no network) rejects instead of answering. */
    return { match: null, error: MATCHMAKING_NOT_INSTALLED };
  }

  const { data, error } = response;
  if (error) return { match: null, error: readableError(error.message) };

  const payload = (data ?? {}) as Record<string, unknown>;
  const role = payload.role === 'guest' ? 'guest' : payload.role === 'host' ? 'host' : null;
  const code = typeof payload.code === 'string' ? payload.code : null;
  if (!role || !code) {
    return { match: null, error: 'The matchmaking service answered with something unreadable.' };
  }

  return {
    match: { role, code, opponent: identityFrom(payload.opponent) },
    error: null,
  };
}

/**
 * Lists an open room so searchers can find it, and keeps it listed.
 *
 * A room somebody is sitting in is exactly what a searcher is looking for, so
 * it belongs in the same list `find_match` reads. Called again periodically:
 * a room whose host is still on screen stays live, a closed tab lets its
 * listing expire.
 */
export async function publishRoom(
  code: string,
  control: string,
  identity: MatchIdentity,
): Promise<void> {
  if (!syncConfigured || !supabase) return;
  try {
    await supabase.rpc('publish_room', {
      p_code: code,
      p_control: control,
      p_identity: identity,
    });
  } catch {
    /* being absent from the list only costs a match that would have happened */
  }
}

/** Removes this room from the list: the seat filled, or the host left. */
export async function withdrawRoom(code: string): Promise<void> {
  if (!syncConfigured || !supabase) return;
  try {
    await supabase.rpc('withdraw_room', { p_code: code });
  } catch {
    /* best effort; the listing expires on its own */
  }
}

/** Withdraws this player's queue row, whatever state the search reached. */
export async function cancelMatch(): Promise<void> {
  if (!syncConfigured || !supabase) return;
  try {
    await supabase.rpc('cancel_match');
  } catch {
    /* leaving the queue is best effort: a stale row expires on its own */
  }
}

/**
 * The queue key for a control. Two players only pair when this string matches,
 * so it carries the clock and nothing else.
 */
export function matchmakingKey(control: {
  untimed: boolean;
  initialSeconds: number;
  bonusSeconds: number;
}): string {
  if (control.untimed) return 'unlimited';
  return `${control.initialSeconds / 60}+${control.bonusSeconds}`;
}
