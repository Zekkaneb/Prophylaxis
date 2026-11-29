import { useState, type ReactNode } from 'react';

/**
 * A profile picture that falls back to the initials it would have shown anyway.
 *
 * The picture is a bucket URL now (migration 0016), so it can be dead in ways
 * this app cannot see: a newer upload replaced the object, the row still names
 * a file that was deleted, or the network simply fails. A broken <img> draws
 * nothing at all, which leaves a hole where a face belongs, so the same
 * monogram the seat shows for a player with no picture is used for a bad one.
 *
 * The failed `src` is remembered rather than a boolean: a new URL is tried
 * again even after an earlier one failed.
 */
export function AvatarImage({
  src,
  fallback,
  className,
}: {
  src?: string | null;
  /** The initials, or any node, shown when there is no picture to show. */
  fallback: ReactNode;
  className?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) return <>{fallback}</>;
  return <img className={className} src={src} alt="" onError={() => setFailed(src)} />;
}
