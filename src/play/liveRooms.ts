import { useEffect, useState } from 'react';
import { supabase, syncConfigured } from '../sync/client.ts';
import type { PvpTimeControl } from './pvp.ts';

/**
 * The online games this account is still in.
 *
 * `games` is readable by the accounts seated in a row (the policy goes through
 * `game_members`), so the Active Games list can be built from Postgres instead
 * of from this device: a game started on the phone shows up on the laptop, and
 * a game whose tab was closed is still there to pick up.
 */

export interface LiveRoom {
  /** The `games` row; the code is what the room is called on screen. */
  id: string;
  code: string;
  status: 'waiting' | 'playing';
  /** The seat this account holds. */
  color: 'w' | 'b';
  /** Which half of the lobby it was in; the host sits White. */
  role: 'host' | 'guest';
  control: PvpTimeControl;
  /** The control id as the room stores it ("5+3", "unlimited"). */
  controlId: string;
}

/**
 * The stored control id back into a control.
 *
 * `games.control` is the id ("5+0", "unlimited"), which does not say which of
 * the bonus mechanics was chosen, so a timed room comes back as Fischer — the
 * same thing every preset means. The server owns the clock either way.
 */
export function controlFromId(id: string): PvpTimeControl {
  if (id === 'unlimited') {
    return { initialSeconds: 0, bonusSeconds: 0, bonusType: 'none', untimed: true };
  }
  const match = /^(\d+)\+(\d+)$/.exec(id);
  if (!match) {
    return { initialSeconds: 300, bonusSeconds: 0, bonusType: 'fischer', untimed: false };
  }
  return {
    initialSeconds: Number(match[1]) * 60,
    bonusSeconds: Number(match[2]),
    bonusType: 'fischer',
    untimed: false,
  };
}

interface RoomRow {
  id: string;
  code: string;
  control: string;
  status: 'waiting' | 'playing';
  created_at: string;
  last_move_at: string;
  game_members: Array<{ user_id: string; color: 'w' | 'b' }> | null;
}

/* The same window `create_game`'s sweep retires on: past it, a row is history
   whatever its status still says. */
const LIVE_WINDOW_MS = 6 * 60 * 60 * 1000;

/**
 * Whether a row is a game someone could still be in.
 *
 * `status` alone is not enough: a room keeps `playing` until somebody tells the
 * server it ended, so an abandoned tab leaves a row that claims to be live.
 * A playing room needs both seats and a move inside the window; a waiting room
 * needs to be recent enough that its host may still be in the lobby.
 */
function isLive(row: RoomRow, now: number): boolean {
  if (row.status === 'playing') {
    if ((row.game_members ?? []).length < 2) return false;
    return now - new Date(row.last_move_at).getTime() < LIVE_WINDOW_MS;
  }
  return now - new Date(row.created_at).getTime() < LIVE_WINDOW_MS;
}

/** `enabled` keeps the query off screens that cannot show the list. */
export function useLiveRooms(enabled: boolean): LiveRoom[] {
  const [rooms, setRooms] = useState<LiveRoom[]>([]);

  useEffect(() => {
    if (!enabled || !syncConfigured || !supabase) {
      setRooms([]);
      return;
    }

    const client = supabase;
    let alive = true;

    const load = async () => {
      const { data: session } = await client.auth.getSession();
      const me = session.session?.user.id;
      if (!alive) return;
      if (!me) {
        setRooms([]);
        return;
      }

      const { data, error } = await client
        .from('games')
        .select('id, code, control, status, created_at, last_move_at, game_members(user_id, color)')
        .in('status', ['waiting', 'playing']);
      if (!alive) return;
      if (error || !data) {
        setRooms([]);
        return;
      }

      const next: LiveRoom[] = [];
      const now = Date.now();
      for (const row of data as RoomRow[]) {
        if (!isLive(row, now)) continue;
        const seat = (row.game_members ?? []).find((member) => member.user_id === me);
        if (!seat) continue;
        next.push({
          id: row.id,
          code: row.code,
          status: row.status,
          color: seat.color,
          role: seat.color === 'w' ? 'host' : 'guest',
          control: controlFromId(row.control),
          controlId: row.control,
        });
      }
      setRooms(next);
    };

    void load();
    /* A game starts or ends while the tab is open, so the list is refreshed on
       return to the tab and on a slow timer, not once on mount. */
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(() => void load(), 60_000);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(timer);
    };
  }, [enabled]);

  return rooms;
}
