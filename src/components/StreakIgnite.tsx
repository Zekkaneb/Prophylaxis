/**
 * StreakIgnite — the fire that catches when a player arrives on a day they have
 * a streak running.
 *
 * It is a one-shot overlay: a lamp lights in the middle of the screen, the flame
 * grows out of it, the count settles over the fire and the whole thing fades
 * before the dashboard is read. Nothing is interactive except dismissing it
 * early, and it removes itself on a timer, so a missed click cannot leave it
 * covering the page.
 */

import { useEffect } from 'react';
import StreakFlame from './StreakFlame';

/** Matches the CSS: ignition, hold, fade. */
const IGNITE_MS = 3400;

export interface StreakIgniteProps {
  streak: number;
  /** Called when the overlay has finished (or was dismissed). */
  onDone: () => void;
}

export default function StreakIgnite({ streak, onDone }: StreakIgniteProps) {
  useEffect(() => {
    const timer = window.setTimeout(onDone, IGNITE_MS);
    return () => window.clearTimeout(timer);
  }, [onDone]);

  return (
    <button
      type="button"
      className="streak-ignite"
      aria-label={`${streak}-day streak. Dismiss.`}
      onClick={onDone}
    >
      <span className="streak-ignite__glow" aria-hidden="true" />
      <span className="streak-ignite__spark" aria-hidden="true">
        <StreakFlame active size={116} />
      </span>
      <span className="streak-ignite__count" aria-hidden="true">
        {streak}
      </span>
      <span className="streak-ignite__label" aria-hidden="true">
        {streak === 1 ? 'day on the fire' : 'days on the fire'}
      </span>
      <span className="streak-ignite__hint" aria-hidden="true">
        A drill, a game or a review today keeps it burning.
      </span>
    </button>
  );
}
