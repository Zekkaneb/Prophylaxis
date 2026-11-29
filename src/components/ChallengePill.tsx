import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { syncConfigured } from '../sync/client.ts';
import { clearChallenge, type Challenge } from '../sync/challenges.ts';
import { profilesByIds, type PublicProfile } from '../sync/profiles.ts';
import { useIncomingChallenges } from '../sync/useFriends.ts';
import { playTone } from '../play/audio/soundManager.ts';
import './ChallengePill.css';

/**
 * The knock at the corner.
 *
 * Challenges used to be visible only in the Play tab's friend panel, so a
 * player reading a course never learned that somebody was waiting. This pill
 * sits bottom-right on every tab and knocks once, with a sound, when a new
 * invitation arrives; accepting it opens the room that invitation names.
 *
 * Which invitations have already knocked is remembered for the tab's lifetime
 * (sessionStorage), so switching tabs or reloading does not repeat the sound —
 * only a genuinely new challenge does.
 */

const KNOCKED_KEY = 'chess-trainer.challenges.knocked.v1';

function readKnocked(): Set<string> {
  try {
    const raw = sessionStorage.getItem(KNOCKED_KEY);
    return new Set<string>(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set<string>();
  }
}

function rememberKnocked(ids: Set<string>) {
  try {
    sessionStorage.setItem(KNOCKED_KEY, JSON.stringify([...ids].slice(-40)));
  } catch {
    /* private mode: the pill still works, it just re-knocks after a reload */
  }
}

export default function ChallengePill({
  onJoin,
}: {
  /** Opens the room the challenge points at; the row is cleared first. */
  onJoin: (challenge: Challenge) => void;
}) {
  const { challenges } = useIncomingChallenges(8000, syncConfigured);
  const [profiles, setProfiles] = useState<Map<string, PublicProfile>>(new Map());
  /* Declined here, but the next poll may still return the row: hide at once. */
  const [hidden, setHidden] = useState<string[]>([]);

  useEffect(() => {
    const ids = challenges.map((challenge) => challenge.from_user);
    if (ids.length === 0) return;
    let live = true;
    void profilesByIds(ids).then((map) => {
      if (live) setProfiles(map);
    });
    return () => {
      live = false;
    };
  }, [challenges]);

  /* One knock per new invitation, however many polls it survives. */
  const knocked = useRef<Set<string> | null>(null);
  if (knocked.current === null) knocked.current = readKnocked();
  useEffect(() => {
    const fresh = challenges.filter((challenge) => !knocked.current!.has(challenge.id));
    if (fresh.length === 0) return;
    for (const challenge of fresh) knocked.current!.add(challenge.id);
    rememberKnocked(knocked.current!);
    void playTone('challenge');
  }, [challenges]);

  const visible = useMemo(
    () =>
      challenges.filter((challenge) => !hidden.includes(challenge.id)).slice(0, 3),
    [challenges, hidden],
  );

  const dismiss = useCallback((challenge: Challenge) => {
    setHidden((ids) => [...ids, challenge.id]);
    void clearChallenge(challenge.id);
  }, []);

  if (visible.length === 0) return null;

  return (
    <div className="challenge-pill" role="status" aria-live="polite">
      <span className="challenge-pill__icon" aria-hidden="true">
        ♟
      </span>
      <div className="challenge-pill__body">
        {visible.map((challenge, index) => {
          const name = profiles.get(challenge.from_user)?.display_name ?? 'A friend';
          return (
            <div className="challenge-pill__row" key={challenge.id}>
              <p>
                {index === 0 ? (
                  <>
                    <strong>{name}</strong> challenges you
                    <span className="challenge-pill__control"> · {challenge.control}</span>
                  </>
                ) : (
                  <>
                    and <strong>{name}</strong>
                    <span className="challenge-pill__control"> · {challenge.control}</span>
                  </>
                )}
              </p>
              <button
                type="button"
                className="challenge-pill__join"
                onClick={() => {
                  void clearChallenge(challenge.id);
                  onJoin(challenge);
                }}
              >
                Join
              </button>
              <button
                type="button"
                className="challenge-pill__dismiss"
                aria-label={`Dismiss ${name}'s challenge`}
                title="Dismiss"
                onClick={() => dismiss(challenge)}
              >
                ✕
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
