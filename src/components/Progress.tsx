import './Progress.css';

/**
 * The app's progress indicators.
 *
 * Every wait in this app is one of two shapes, and both are shown the same way
 * in the same place: a spinner and one specific sentence about what is
 * happening. "Loading…" is deliberately avoided — it says nothing the spinner
 * has not already said, and the guidance is explicit that vague labels add no
 * value.
 *
 * These are transient by contract: the caller renders them only while a request
 * or a read is in flight, so they disappear when it settles. Nothing here owns
 * its own timer.
 */

export function Spinner({
  size = 'md',
  className,
}: {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  return (
    <span
      className={['spinner', size === 'md' ? '' : `spinner--${size}`, className ?? '']
        .filter(Boolean)
        .join(' ')}
      /* The sentence beside it is the label; this is decoration. */
      aria-hidden="true"
    />
  );
}

export function LoadingPanel({
  title,
  detail,
  compact = false,
  className,
}: {
  /** What is happening, specifically: "Opening your saved sets". */
  title: string;
  /** One line of context, only when it tells the reader something useful. */
  detail?: string;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div
      className={['loading', compact ? 'loading--compact' : '', className ?? '']
        .filter(Boolean)
        .join(' ')}
      /* role=status announces the text once, without stealing focus. */
      role="status"
    >
      <Spinner size={compact ? 'md' : 'lg'} />
      {/* Divs, not paragraphs: several of the containers this appears in style
          every <p> inside them (13px muted type, bottom margins), which fought
          the panel's own typography on the leaderboard, the endgame roadmap and
          the play empty states. */}
      <div className="loading__title">{title}</div>
      {detail ? <div className="loading__detail">{detail}</div> : null}
    </div>
  );
}
