/**
 * The streak flame.
 *
 * One glyph, two states: a cold grey outline when the habit has lapsed, and a
 * lit flame that flickers on its own when a streak is running. It is the same
 * drawing in both cases, so the dashboard does not jump when the state flips —
 * only the colour, the glow and the motion change.
 *
 * The outline is mirror-symmetric about the middle of the view box and the tip
 * sits on the centre line, so the flame stands upright wherever it is placed
 * instead of leaning to one side.
 */

export interface StreakFlameProps {
  /** Lit when there is a streak to keep, cold when there is not. */
  active: boolean;
  size?: number;
}

export default function StreakFlame({ active, size = 22 }: StreakFlameProps) {
  return (
    <svg
      className={`streak-flame${active ? ' is-lit' : ' is-cold'}`}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
    >
      {/* Outer flame: the slow, wide lick of fire. */}
      <path
        className="streak-flame__body"
        d="M12 1.6c.9 2.9 2.6 5.1 4.2 7.1 1.4 1.7 2.2 3.7 2.2 5.8 0 3.5-2.9 6.4-6.4 6.4s-6.4-2.9-6.4-6.4c0-2.1.8-4.1 2.2-5.8 1.6-2 3.3-4.2 4.2-7.1Z"
      />
      {/* Inner core: brighter, and the part that moves fastest. */}
      <path
        className="streak-flame__core"
        d="M12 9.3c1.6 2.1 2.7 3.5 2.7 5a2.7 2.7 0 0 1-5.4 0c0-1.5 1.1-2.9 2.7-5Z"
      />
    </svg>
  );
}
