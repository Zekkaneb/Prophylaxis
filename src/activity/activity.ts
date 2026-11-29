/**
 * The daily activity log.
 *
 * The streak used to be computed from three tables — drills, reviews and played
 * games — so a session spent on puzzles, an endgame module or the analysis board
 * left no trace and the run broke. Every completion now appends one small row
 * here instead, whatever it was, and the dashboard reads the streak from those
 * rows (plus the older tables, so history earned before this log existed still
 * counts).
 *
 * Nothing here is authoritative: the log only answers "did the player complete
 * anything on day X", so a failed write must never fail the action that earned
 * it.
 */

import { db, type ActivityRow } from '../db.ts';

/** Every kind of finished work the app can award a day for. */
export type ActivityKind = 'drill' | 'puzzle' | 'review' | 'analysis' | 'game' | 'endgame';

export const ACTIVITY_LABELS: Record<ActivityKind, string> = {
  drill: 'a drill',
  puzzle: 'a puzzle cycle',
  review: 'a game review',
  analysis: 'an analysis session',
  game: 'a game',
  endgame: 'an endgame module',
};

/**
 * Appends one completion. `detail` is for the human reading the log later (a
 * course, a chapter, a module); the streak only needs `at`.
 */
export async function recordActivity(kind: ActivityKind, detail?: string): Promise<void> {
  try {
    const row: ActivityRow = { kind, at: Date.now() };
    if (detail) row.detail = detail.slice(0, 120);
    await db.activity.add(row);
  } catch {
    /* Private mode or a blocked write: the drill or game still happened. */
  }
}

/** The most recent completions, newest first. */
export async function listRecentActivity(limit = 500): Promise<ActivityRow[]> {
  try {
    return await db.activity.orderBy('at').reverse().limit(limit).toArray();
  } catch {
    return [];
  }
}

/** Local calendar day as a comparable key. */
export function dayKey(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** The days that carry at least one completion. */
export function daysFromActivity(rows: readonly ActivityRow[]): Set<string> {
  const days = new Set<string>();
  for (const row of rows) if (row.at) days.add(dayKey(row.at));
  return days;
}

/**
 * Consecutive days ending today, or ending yesterday before today's first
 * completion — a streak is not broken until a whole day has gone by unused.
 */
export function streakLength(days: ReadonlySet<string>): number {
  if (days.size === 0) return 0;
  const cursor = new Date();
  if (!days.has(dayKey(cursor.getTime()))) cursor.setDate(cursor.getDate() - 1);
  let streak = 0;
  while (days.has(dayKey(cursor.getTime()))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

export interface WeekDay {
  dayKey: string;
  letter: string;
  label: string;
  active: boolean;
  today: boolean;
}

/** The last seven days, oldest first, for the strip under the streak ring. */
export function weekStrip(days: ReadonlySet<string>): WeekDay[] {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(midnight);
    date.setDate(midnight.getDate() - (6 - index));
    const key = dayKey(date.getTime());
    return {
      dayKey: key,
      letter: date.toLocaleDateString(undefined, { weekday: 'narrow' }),
      label: date.toLocaleDateString(undefined, {
        weekday: 'long',
        day: 'numeric',
        month: 'short',
      }),
      active: days.has(key),
      today: index === 6,
    };
  });
}
