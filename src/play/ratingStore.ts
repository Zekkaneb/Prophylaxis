import { useEffect, useState } from 'react';
import { db, type UserRatingRow } from '../db.ts';
import { supabase, syncConfigured } from '../sync/client.ts';
import { recordSyncedChange } from '../sync/outbox.ts';
import {
  applyResult,
  categoryForSeconds,
  RATING_CATEGORIES,
  RATING_MIN,
  type RatingCategory,
  type RatingOutcome,
} from './customRating.ts';
import { NORM_WINDOW, performanceRating, type TitleId } from './titles.ts';
import { evaluateTitles } from './titleStore.ts';

/**
 * The four ratings, stored in Dexie and pushed through the sync outbox like any
 * other row.
 *
 * Reads are cheap and local: every screen that shows a rating reads the rows it
 * needs, and a single `RATING_EVENT` tells mounted screens to re-read after a
 * game. Nothing here keeps a second copy of the numbers, so a sync pull and a
 * finished game can never disagree about what is stored.
 */

export const RATING_EVENT = 'openinglab:ratings-changed';

/** How many ratings the trend line keeps; roughly a dozen games of history. */
export const HISTORY_POINTS = 14;

/** What a player who has not chosen a seed yet starts from. */
export const DEFAULT_SEED_RATING = 800;

export type RatingMap = Partial<Record<RatingCategory, UserRatingRow>>;

function notify(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(RATING_EVENT));
}

export async function loadRatings(): Promise<RatingMap> {
  const rows = await db.user_ratings.toArray();
  const map: RatingMap = {};
  for (const row of rows) {
    if (RATING_CATEGORIES.includes(row.category)) map[row.category] = row;
  }
  return map;
}

/**
 * The rating a game of this clock is played at.
 *
 * This is the number a nameplate prints: the player's real rating in the
 * category the game belongs to, never a figure typed into a profile.
 */
export function ratingForSeconds(
  ratings: RatingMap,
  initialSeconds: number,
  untimed = false,
): number {
  return ratings[categoryForSeconds(initialSeconds, untimed)]?.rating ?? 0;
}

/** The rating of the category played most recently; 0 before anything is rated. */
export function latestRating(ratings: RatingMap): number {
  let newest: UserRatingRow | null = null;
  for (const row of Object.values(ratings)) {
    if (!row) continue;
    if (!newest || (row.updated_at ?? 0) > (newest.updated_at ?? 0)) newest = row;
  }
  return newest?.rating ?? 0;
}

/** Live ratings for any screen that prints one. */
export function useRatingsMap(): RatingMap {
  const [map, setMap] = useState<RatingMap>({});

  useEffect(() => {
    let cancelled = false;
    const read = () => {
      void loadRatings().then((next) => {
        if (!cancelled) setMap(next);
      });
    };
    read();
    window.addEventListener(RATING_EVENT, read);
    return () => {
      cancelled = true;
      window.removeEventListener(RATING_EVENT, read);
    };
  }, []);

  return map;
}

/** True once the player has picked a placement seed. */
export function isSeeded(ratings: RatingMap): boolean {
  return RATING_CATEGORIES.some((category) => Boolean(ratings[category]));
}

/**
 * Starts every category at the chosen seed.
 *
 * All four, not just the one they happen to play first: a rating table with
 * three empty rows would print blanks in the history and on the lobby, and the
 * placement choice is exactly as good a guess for the category they have not
 * tried yet.
 */
export async function seedRatings(rating: number): Promise<RatingMap> {
  const value = Math.round(Math.max(RATING_MIN, rating));
  const now = Date.now();
  for (const category of RATING_CATEGORIES) {
    const row: UserRatingRow = {
      category,
      rating: value,
      peak: value,
      floor: 0,
      streak: 0,
      games_played: 0,
      updated_at: now,
    };
    await db.user_ratings.put(row);
    await recordSyncedChange('user_ratings', category, false);
  }
  notify();
  return loadRatings();
}

async function writeRow(row: UserRatingRow): Promise<void> {
  await db.user_ratings.put(row);
  await recordSyncedChange('user_ratings', row.category, false);
}

/**
 * Writes the rating the game server paid, without recomputing it.
 *
 * Online PvP no longer calls `applyRatedGame`: the server owns that result
 * (`finish_game` in migration 0015) and broadcasts the new rating and delta.
 * This mirrors the authoritative number into the local rows so the dashboard,
 * the rating card and the ladder all print the same figure. It is still a
 * *display* copy — nothing here is published to `profiles` except through
 * `publish_profile`, which reads the server's `player_ratings`.
 */
export async function applyServerRating(input: {
  category: RatingCategory;
  rating: number;
  delta: number;
  /** Server stamp of the paid row, when the result carried one. */
  serverUpdatedAt?: number | null;
}): Promise<UserRatingRow> {
  const existing = await db.user_ratings.get(input.category);
  const rating = Math.round(input.rating);
  const history = [...(existing?.history ?? [input.rating]), rating].slice(-HISTORY_POINTS);
  const row: UserRatingRow = {
    category: input.category,
    rating,
    peak: Math.max(existing?.peak ?? rating, rating),
    floor: existing?.floor ?? 0,
    streak: existing?.streak ?? 0,
    games_played: (existing?.games_played ?? 0) + 1,
    norm_games: existing?.norm_games,
    last_delta: Math.round(input.delta),
    history,
    updated_at: Date.now(),
    /* The stamp names the exact server row these numbers came from. A game
       server that does not send one leaves the known stamp in place, and the
       next read from `player_ratings` moves it forward. */
    server_updated_at:
      typeof input.serverUpdatedAt === 'number' && Number.isFinite(input.serverUpdatedAt)
        ? input.serverUpdatedAt
        : existing?.server_updated_at,
  };
  await writeRow(row);
  notify();
  return row;
}

/** One row as the server's `player_ratings` table stores it. */
interface ServerRatingRow {
  category: RatingCategory;
  rating: number;
  peak: number;
  games_played: number;
  delta: number | null;
  history: number[] | null;
  updated_at: string | null;
}

/** The read in flight, if there is one. */
let refreshing: Promise<void> | null = null;

/**
 * Adopts every rating the server holds for this account.
 *
 * `finish_game` is the only writer of an online result, and its broadcast
 * reaches the board that was open when the game ended. A game that ended while
 * the tab was closed, or one played on another device, never arrives that way,
 * so the local rows — what the rating card, the lobby nameplate and the ladder
 * print — can sit on an older number than the one the server paid. Reading the
 * server's rows back closes that gap; fields the server does not keep (the
 * milestone floor, the win streak, the norm window) stay as they are.
 *
 * Only a row the server stamped *after* the stamp this row was built from is
 * adopted. Both stamps are the server's: the device clock takes no part, so a
 * fast clock cannot hide a real result. A bot game writes this row and never
 * reaches `player_ratings`, so a server number that has not moved must not
 * undo a rating earned against a bot.
 *
 * The first time a category meets its server row there is no baseline to order
 * by, and that meeting is settled in the server's favour: the server's rating
 * replaces the local one, so a paid result lands even when the game ended
 * while the tab was closed. Whatever that category had earned against bots is
 * replaced at that one moment — a bot number and a ladder number cannot be
 * added together without inventing a figure nobody can check. The peak and the
 * milestone floor are kept: the highest number this category showed and the
 * floor it earned stay, so the progress the player saw is not erased — only
 * the current rating is re-based. From then on the row carries the server
 * stamp it was built from, and no bot game can overwrite a result the server
 * has already paid.
 *
 * Best effort and silent: a guest, an offline build or a project whose game
 * server does not stamp its rows leaves the stored numbers alone.
 */
export function refreshRatingsFromServer(): Promise<void> {
  if (!syncConfigured || !supabase) return Promise.resolve();
  /* The shell asks on app load, the PvP tab asks on mount, and both can be in
     flight at once. One read answers all of them. */
  if (refreshing) return refreshing;
  refreshing = readServerRatings().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** The read itself, ordered by the server's stamps and nothing else. */
async function readServerRatings(): Promise<void> {
  if (!supabase) return;
  try {
    const { data: session } = await supabase.auth.getSession();
    const userId = session.session?.user.id;
    if (!userId) return;

    const { data, error } = await supabase
      .from('player_ratings')
      .select('category, rating, peak, games_played, delta, history, updated_at')
      .eq('user_id', userId);
    if (error || !data) return;

    let changed = false;
    for (const server of data as ServerRatingRow[]) {
      if (!RATING_CATEGORIES.includes(server.category)) continue;
      const serverTime = server.updated_at ? Date.parse(server.updated_at) : Number.NaN;
      /* No usable stamp means no order: an older row cannot be told from a
         newer one, so the stored number stays. */
      if (!Number.isFinite(serverTime)) continue;

      const existing = await db.user_ratings.get(server.category);
      const known = existing?.server_updated_at;
      /* A stamp this row was already built from has nothing new to say. With
         no stamp there is no order to keep, and the paid result must land. */
      if (existing && known !== undefined && serverTime <= known) continue;

      const rating = Math.round(server.rating);
      /* Re-basing on the server's rating must not lower a peak this category
         already reached — against bots or on the ladder. */
      const peak = Math.max(existing?.peak ?? 0, Math.round(server.peak ?? rating));
      const gamesPlayed = Math.round(server.games_played ?? 0);
      if (
        existing &&
        existing.rating === rating &&
        existing.peak === peak &&
        existing.games_played === gamesPlayed
      ) {
        /* The numbers already agree, but the stamp may not be known yet — and
           without it the next read has nothing to order against and would
           re-base this row over a bot game. Remember the stamp, leave the
           numbers alone. */
        if (known !== serverTime) await writeRow({ ...existing, server_updated_at: serverTime });
        continue;
      }

      const history = Array.isArray(server.history) ? server.history.slice(-HISTORY_POINTS) : [];
      await writeRow({
        category: server.category,
        rating,
        peak,
        floor: existing?.floor ?? 0,
        streak: existing?.streak ?? 0,
        games_played: gamesPlayed,
        norm_games: existing?.norm_games,
        last_delta: server.delta ?? 0,
        history: history.length > 0 ? history : [rating],
        updated_at: Date.now(),
        server_updated_at: serverTime,
      });
      changed = true;
    }
    if (changed) notify();
  } catch {
    /* A display copy is not worth an error on a screen that may be busy. */
  }
}

export interface RatedGameInput {
  category: RatingCategory;
  opponentRating: number;
  /** 1 win, 0.5 draw, 0 loss, from the player's side. */
  score: 0 | 0.5 | 1;
  opponentIsBot?: boolean;
  /** False for games that must not move the rating (hints, takebacks, practice). */
  rated?: boolean;
}

export interface RatedGameResult {
  before: UserRatingRow;
  after: UserRatingRow;
  outcome: RatingOutcome;
  /** This game's performance rating, the number the norms average. */
  performance: number;
  /** Titles this game unlocked, for the congratulations card. */
  unlocked: TitleId[];
}

/**
 * Applies one finished game to its category.
 *
 * Serialised per category through a promise chain: two games ending at once
 * (a resign and a flag) must not both read the same "before" row and write
 * twice from it.
 */
const queues = new Map<RatingCategory, Promise<unknown>>();

export function applyRatedGame(input: RatedGameInput): Promise<RatedGameResult> {
  const previous = queues.get(input.category) ?? Promise.resolve();
  const run = previous.then(
    () => applyNow(input),
    () => applyNow(input),
  );
  queues.set(
    input.category,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

async function applyNow(input: RatedGameInput): Promise<RatedGameResult> {
  const existing = await db.user_ratings.get(input.category);
  const before: UserRatingRow =
    existing ??
    {
      category: input.category,
      rating: DEFAULT_SEED_RATING,
      peak: DEFAULT_SEED_RATING,
      floor: 0,
      streak: 0,
      games_played: 0,
      updated_at: Date.now(),
    };

  /* Performance is the opponent's strength seen through the result; the norm
     window keeps the newest few, so a title always reflects recent play. */
  const performance = performanceRating(input.opponentRating, input.score);
  const rated = input.rated ?? true;
  const window = rated
    ? [performance, ...(Array.isArray(before.norm_games) ? before.norm_games : [])].slice(
        0,
        NORM_WINDOW,
      )
    : before.norm_games;

  const outcome = applyResult({
    rating: before.rating,
    peak: before.peak,
    floor: before.floor,
    streak: before.streak,
    gamesPlayed: before.games_played,
    opponentRating: input.opponentRating,
    score: input.score,
    opponentIsBot: input.opponentIsBot ?? false,
    rated: input.rated ?? true,
  });

  const after: UserRatingRow = {
    category: input.category,
    rating: outcome.rating,
    peak: outcome.peak,
    floor: outcome.floor,
    streak: outcome.streak,
    games_played: outcome.gamesPlayed,
    norm_games: window,
    /* Kept beside the rating: the leaderboard prints the last move, and a
       rating row that forgot it could not answer "up or down?". */
    last_delta: outcome.rating - before.rating,
    /* The trend the leaderboard draws: the newest readings, oldest first. */
    history: [...(before.history ?? [before.rating]), outcome.rating].slice(-HISTORY_POINTS),
    updated_at: Date.now(),
  };

  await writeRow(after);
  notify();

  /* The ladder is checked on every rated game; titles are never revoked, so a
     returning empty list simply means nothing new this time. */
  const unlocked = rated ? await evaluateTitles() : [];
  return { before, after, outcome, performance, unlocked };
}
