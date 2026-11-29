import { useCallback, useEffect, useState } from 'react';
import {
  friendUserId,
  loadFriendships,
  type FriendLists,
} from './friends.ts';
import { profilesByIds, type PublicProfile } from './profiles.ts';
import { listIncomingChallenges, type Challenge } from './challenges.ts';

/**
 * The friends list, resolved to names.
 *
 * Two requests, one shape: the friendship rows say who, the profiles say what
 * to print. Both screens that show friends (the friends tab and the "play a
 * friend" panel) read from here rather than each rolling their own.
 */
export function useFriends(enabled = true): {
  lists: FriendLists | null;
  profiles: Map<string, PublicProfile>;
  error: string | null;
  loading: boolean;
  reload: () => Promise<void>;
} {
  const [lists, setLists] = useState<FriendLists | null>(null);
  const [profiles, setProfiles] = useState<Map<string, PublicProfile>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    const loaded = await loadFriendships();
    setLists(loaded.lists);
    setError(loaded.error);
    if (!loaded.lists) {
      setProfiles(new Map());
      setLoading(false);
      return;
    }
    const ids = [
      ...loaded.lists.friends,
      ...loaded.lists.incoming,
      ...loaded.lists.outgoing,
    ].map((row) => friendUserId(row, loaded.lists!.me));
    setProfiles(await profilesByIds(ids));
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void reload();
  }, [enabled, reload]);

  return { lists, profiles, error, loading, reload };
}

/**
 * Challenges waiting for this player.
 *
 * Polled rather than streamed: the row is a knock, and a few seconds of delay
 * is a fair price for not depending on a Realtime publication being configured.
 * The poll also runs when the window regains focus, which is when a player
 * comes back from another tab. `enabled` keeps the global knock quiet on a
 * machine with no online play installed, where there is nothing to receive.
 */
export function useIncomingChallenges(intervalMs = 8000, enabled = true): {
  challenges: Challenge[];
  refresh: () => void;
} {
  const [challenges, setChallenges] = useState<Challenge[]>([]);

  const refresh = useCallback(() => {
    void listIncomingChallenges().then((result) => setChallenges(result.challenges));
  }, []);

  useEffect(() => {
    if (!enabled) {
      setChallenges([]);
      return;
    }
    refresh();
    const timer = window.setInterval(refresh, intervalMs);
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh, intervalMs, enabled]);

  return { challenges, refresh };
}
