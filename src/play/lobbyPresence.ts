import { useEffect, useState } from 'react';
import { supabase, syncConfigured } from '../sync/client.ts';

/**
 * Who is in the app right now.
 *
 * One Realtime presence channel (`lobby`) that every open app joins, shared by
 * every screen that asks: two components mounting their own subscription to the
 * same topic would fight over the channel's state. Presence is per connection,
 * so the count is people who actually have the app open — which is what
 * "players online" should mean — and the same state tells the friends list who
 * of them is around.
 */

export interface LobbyPresence {
  /** Signed-in players plus anonymous guests, one per open app. */
  count: number;
  /** Account ids currently connected; empty when nobody is signed in. */
  onlineIds: ReadonlySet<string>;
  /** False until the channel has answered once. */
  ready: boolean;
}

const EMPTY: LobbyPresence = { count: 0, onlineIds: new Set(), ready: false };

let snapshot: LobbyPresence = EMPTY;
let channel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null;
let subscribers = 0;
const listeners = new Set<(value: LobbyPresence) => void>();

function publish(next: LobbyPresence): void {
  snapshot = next;
  for (const listener of listeners) listener(next);
}

async function start(): Promise<void> {
  if (!syncConfigured || !supabase || channel) return;
  const client = supabase;

  let userId: string | null = null;
  try {
    const { data } = await client.auth.getSession();
    userId = data.session?.user.id ?? null;
  } catch {
    userId = null;
  }
  /* Everyone left, or someone else already opened the channel, while the
     session was being read. */
  if (subscribers === 0 || channel) return;

  const key = userId ?? `guest-${Math.random().toString(36).slice(2, 10)}`;
  const opened = client.channel('lobby', { config: { presence: { key } } });
  channel = opened;

  opened.on('presence', { event: 'sync' }, () => {
    if (channel !== opened) return;
    const states = opened.presenceState() as Record<string, Array<{ user_id?: string | null }>>;
    const ids = new Set<string>();
    let anonymous = 0;
    for (const entries of Object.values(states)) {
      const signedIn = entries.find((entry) => typeof entry.user_id === 'string');
      if (signedIn?.user_id) ids.add(signedIn.user_id);
      else anonymous += 1;
    }
    publish({ count: ids.size + anonymous, onlineIds: ids, ready: true });
  });

  opened.subscribe((status) => {
    if (status === 'SUBSCRIBED' && channel === opened) {
      void opened.track({ user_id: userId }).catch(() => {});
    }
  });
}

function stop(): void {
  const current = channel;
  channel = null;
  if (current) void supabase?.removeChannel(current).catch(() => {});
  publish(EMPTY);
}

export function useLobbyPresence(): LobbyPresence {
  const [state, setState] = useState<LobbyPresence>(snapshot);

  useEffect(() => {
    subscribers += 1;
    listeners.add(setState);
    setState(snapshot);
    if (subscribers === 1) void start();
    return () => {
      listeners.delete(setState);
      subscribers -= 1;
      if (subscribers === 0) stop();
    };
  }, []);

  return state;
}
