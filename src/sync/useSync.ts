import { useCallback, useEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { activeDatabaseName } from '../db.ts';
import {
  databaseNameFor,
  ensureDatabaseFor,
  readDatabaseOwner,
  LOCAL_OWNER,
} from './accountDatabase.ts';
import { rememberLocalProfile, restoreLocalProfileAfterSignOut } from './accountProfile.ts';
import { refreshRatingsFromServer } from '../play/ratingStore.ts';
import { supabase, syncConfigured, syncDisabledReason, type SyncDisabledReason } from './client.ts';
import { QUEUE_EVENT } from './outbox.ts';
import { pendingChangeCount, runSync } from './sync.ts';

/**
 * The newest migration that re-creates `sync_rows_known_table` with every synced
 * table in it. Because each allow-list migration supersedes the last, running
 * this one file fixes any "unknown table" rejection — naming an older file here
 * is what told players to run the woodpecker-set migration for `user_ratings`.
 */
const LATEST_ALLOW_LIST = '0010_saved_games.sql';

function allowListHint(tables: string[]): string {
  const named = tables.length ? tables.join(', ') : 'these rows';
  return ` Run supabase/migrations/${LATEST_ALLOW_LIST} in the Supabase SQL editor: the server's allow-list still excludes ${named}.`;
}

/**
 * Signed-in state plus a background sync loop.
 *
 * Nothing here gates the app: without a session every feature works exactly as
 * before and the outbox simply accumulates (empty until something is saved).
 * Signing in starts pulling and pushing; signing out stops the loop and leaves
 * the local rows alone.
 */

export type SyncStatus = 'idle' | 'syncing' | 'error';

export interface SyncController {
  /** False in the single-file/offline build, which has no backend. */
  configured: boolean;
  /** Why it is off, so the panel can say something useful. */
  disabledReason: SyncDisabledReason | null;
  /** False until the stored session has been read once. */
  ready: boolean;
  email: string | null;
  status: SyncStatus;
  /** Human-readable result or failure of the last attempt. */
  message: string | null;
  /** Local changes not yet uploaded. */
  pending: number;
  /** Which local database the count belongs to. */
  database: string;
  signIn: (email: string, password: string) => Promise<string | null>;
  signUp: (
    email: string,
    password: string,
    metadata?: Record<string, unknown>,
  ) => Promise<string | null>;
  signOut: () => Promise<void>;
  syncNow: () => Promise<void>;
}

const SYNC_INTERVAL_MS = 60_000;

function describe(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  return String(cause);
}

export function useSync(): SyncController {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(!syncConfigured);
  const [status, setStatus] = useState<SyncStatus>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  const [database, setDatabase] = useState(() => (syncConfigured ? activeDatabaseName() : ''));
  const busyRef = useRef(false);

  const refreshPending = useCallback(async () => {
    if (!syncConfigured) return;
    try {
      setPending(await pendingChangeCount());
    } catch {
      /* counting is cosmetic */
    }
  }, []);

  const syncNow = useCallback(async () => {
    if (!supabase || !session?.user || busyRef.current) return;
    busyRef.current = true;
    setStatus('syncing');
    try {
      /* Another account's rows must never be uploaded under this session. */
      if ((await readDatabaseOwner()) !== session.user.id) {
        setStatus('idle');
        setMessage('Opening this account’s database…');
        return;
      }

      const report = await runSync(session.user.id);
      await refreshPending();

      /* "Nothing was downloaded" and "could not download" must not read the
         same: only the first means everything is up to date. */
      if (report.pullFailed) {
        setStatus('error');
        setMessage(
          `Could not download other devices’ games (${report.pullError ?? 'unknown error'}). ` +
            `Nothing here was lost${report.pushed > 0 ? `, and ${report.pushed} were uploaded` : ''}.`,
        );
        return;
      }

      /* Some rows were refused outright. Say so plainly and point at the
         queue: they are not lost, but they will not arrive either. */
      if (report.pushRejected > 0) {
        const tables = report.pushRejectedRows.length
          ? ` from ${report.pushRejectedRows.join(', ')}`
          : '';
        /* Name the fix when the server's own message identifies it: this is
           the one rejection a user can resolve and the app can recognise. */
        const hint = /sync_rows_known_table/.test(report.pushError ?? '')
          ? allowListHint(report.pushRejectedRows)
          : '';
        setStatus('error');
        setMessage(
          `The server refused ${report.pushRejected} change(s)${tables}: ${report.pushError ?? 'unknown error'}. ` +
            `They stay queued here; ${report.pushed} other change(s) were uploaded.${hint}`,
        );
        return;
      }

      /* A row every other device can read but this one cannot store is worth
         saying out loud, even though the rest of the pass succeeded. */
      if (report.pullSkipped > 0) {
        setStatus('error');
        setMessage(
          `Synced ${report.pushed} up, ${report.pulled} down, but ${report.pullSkipped} row(s) could not be applied here. Your games are still safe on the server.`,
        );
        return;
      }

      setStatus('idle');
      setMessage(
        report.pushed + report.pulled === 0
          ? 'Everything is up to date.'
          : `Synced ${report.pushed} up, ${report.pulled} down.`,
      );
    } catch (cause) {
      setStatus('error');
      setMessage(`Sync failed: ${describe(cause)}. Your games are still saved here.`);
    } finally {
      busyRef.current = false;
    }
  }, [refreshPending, session]);

  /* Read the stored session once, then follow every change. */
  useEffect(() => {
    if (!supabase) return;
    let cancelled = false;

    void supabase.auth
      .getSession()
      .then(({ data }) => {
        if (cancelled) return;
        setSession(data.session ?? null);
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) setReady(true);
      });

    const { data } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
      setMessage(null);
    });

    return () => {
      cancelled = true;
      data.subscription.unsubscribe();
    };
  }, []);

  /*
   * Keep the pending count honest even when signed out.
   *
   * The event is what makes it live: a puzzle set created while the panel is
   * open must show up as "2 to upload" immediately, not only after the next
   * sync. The interval is a slow safety net for writes that bypass the outbox
   * helpers, and it also picks up a database switch.
   */
  useEffect(() => {
    void refreshPending();
    setDatabase(syncConfigured ? activeDatabaseName() : '');

    const onQueued = () => void refreshPending();
    window.addEventListener(QUEUE_EVENT, onQueued);
    const timer = window.setInterval(() => void refreshPending(), 15_000);

    return () => {
      window.removeEventListener(QUEUE_EVENT, onQueued);
      window.clearInterval(timer);
    };
  }, [refreshPending]);

  /*
   * Each account reads and writes its own database. The boot step opens the
   * right one before the first render; this handles a sign-in or sign-out that
   * happens while the app is already running, where the cheapest correct
   * answer is to reload onto the new database rather than unpick the state
   * every view is holding.
   */
  useEffect(() => {
    if (!syncConfigured || !ready) return;
    const desired = session?.user?.id ?? LOCAL_OWNER;
    let cancelled = false;

    void (async () => {
      /* The open database's *name* decides, not the synced `owner` row: a
         database created before that row existed reported `local`, so signing
         out left the account's games and name on screen. Signing out must also
         hand the device's own profile back to the nameplate. */
      if (cancelled || activeDatabaseName() === databaseNameFor(desired)) return;

      setMessage('Opening this account’s database…');
      try {
        /* Onto an account: keep the device's own profile safe first. Off it:
           put that profile back. */
        if (desired === LOCAL_OWNER) restoreLocalProfileAfterSignOut();
        else rememberLocalProfile();
        await ensureDatabaseFor(desired);
      } catch (cause) {
        setStatus('error');
        setMessage(`Could not open that account’s database: ${describe(cause)}`);
        return;
      }
      window.location.reload();
    })();

    return () => {
      cancelled = true;
    };
  }, [ready, session]);

  /*
   * Adopt the online ratings once the account's database is open.
   *
   * A result earned on another device reaches only `player_ratings`; the local
   * rows that the rating card, the lobby nameplate and the ladder print keep
   * the last number this device saw. The PvP tab reads them, but a player who
   * never opens that tab would never see the change. One read here, on app
   * load and after a sign-in, closes that gap.
   *
   * The read is ordered by the server's own row stamps, so the device clock
   * takes no part. Skipped while another account's database is still open:
   * the effect above reloads onto the right one, and this runs again there.
   */
  const signedInId = session?.user?.id ?? null;
  useEffect(() => {
    if (!syncConfigured || !ready || !signedInId) return;
    if (activeDatabaseName() !== databaseNameFor(signedInId)) return;
    void refreshRatingsFromServer();
  }, [ready, signedInId]);

  /* Sync on sign-in, on reconnect, and on a slow timer. */
  useEffect(() => {
    if (!supabase || !session?.user) return;

    void syncNow();

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void syncNow();
    }, SYNC_INTERVAL_MS);

    const onOnline = () => void syncNow();
    window.addEventListener('online', onOnline);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', onOnline);
    };
  }, [session, syncNow]);

  const signIn = useCallback(async (email: string, password: string) => {
    if (!supabase) return 'This build has no backend.';
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    return error ? error.message : null;
  }, []);

  const signUp = useCallback(
    async (email: string, password: string, metadata?: Record<string, unknown>) => {
      if (!supabase) return 'This build has no backend.';
      /* The name and rating live in `user_metadata`, so they arrive with the
         account on every device instead of being synced rows. */
      const { error } = await supabase.auth.signUp({
        email,
        password,
        options: metadata ? { data: metadata } : undefined,
      });
      if (error) return error.message;
      setMessage('Account created. If your project asks for confirmation, check your email first.');
      return null;
    },
    [],
  );

  const signOut = useCallback(async () => {
    if (!supabase) return;
    try {
      await supabase.auth.signOut();
    } catch {
      /* A sign-out that cannot reach the server must still sign this device
         out: the local session is what keeps the account's games and name on
         screen. */
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    }
    /* The name the account put on this device goes back to what it was; the
       database switch below then reloads onto the local rows. */
    restoreLocalProfileAfterSignOut();
    setStatus('idle');
    setMessage('Signed out. Games stay saved on this device.');
  }, []);

  return {
    configured: syncConfigured,
    disabledReason: syncDisabledReason,
    ready,
    email: session?.user?.email ?? null,
    status,
    message,
    pending,
    database,
    signIn,
    signUp,
    signOut,
    syncNow,
  };
}
