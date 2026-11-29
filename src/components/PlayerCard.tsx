import { useEffect, useMemo, useState } from 'react';
import { countryName } from '../profile/countries.ts';
import { titleForRating } from '../play/titles.ts';
import { profileJoinedAt, profilesByIds, type PublicProfile } from '../sync/profiles.ts';
import { Flag } from './Flag';
import { PlayerNameplate } from './PlayerNameplate';
import './player-card.css';

/**
 * Another player's card.
 *
 * What can be shown is what they publish: name, rating, flag and the date their
 * profile first appeared. Their games and private ratings live in their own
 * synced rows and are not readable by anyone else, so this card does not
 * pretend to have them.
 */

export type ProfileRelation = 'self' | 'friend' | 'incoming' | 'outgoing' | 'none';

export interface PlayerCardProps {
  userId: string;
  relation: ProfileRelation;
  /** Their account is connected right now. */
  online: boolean;
  /** The clock the challenge button should use, when there is one. */
  challengeLabel?: string | null;
  onClose: () => void;
  onChallenge?: (userId: string) => void;
  onAddFriend?: (userId: string) => void;
  onAccept?: (userId: string) => void;
  onRemove?: (userId: string) => void;
  busy?: boolean;
  notice?: string | null;
}

function joinedLabel(createdAt: string | null | undefined): string {
  if (!createdAt) return '—';
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
}

export function PlayerCard({
  userId,
  relation,
  online,
  challengeLabel,
  onClose,
  onChallenge,
  onAddFriend,
  onAccept,
  onRemove,
  busy = false,
  notice = null,
}: PlayerCardProps) {
  const [profile, setProfile] = useState<PublicProfile | null>(null);
  const [joined, setJoined] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void Promise.all([profilesByIds([userId]), profileJoinedAt(userId)]).then(
      ([rows, joinedAt]) => {
        if (!alive) return;
        setProfile(rows.get(userId) ?? null);
        setJoined(joinedAt);
        setLoading(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [userId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const title = useMemo(
    () => (profile ? titleForRating(profile.elo) : null),
    [profile],
  );

  const name = profile?.display_name ?? (loading ? 'Loading…' : 'Player');
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('') || '?';

  return (
    <div className="player-card">
      <button
        type="button"
        className="player-card__scrim"
        aria-label="Close profile"
        onClick={onClose}
      />
      <section className="player-card__panel" role="dialog" aria-label={`${name}'s profile`}>
        <header className="player-card__head">
          <span className="play-avatar play-avatar--xl player-card__avatar" aria-hidden="true">
            <span className="play-avatar__initial">{initials}</span>
          </span>
          <div className="player-card__who">
            <h2>
              <PlayerNameplate name={name} rating={profile?.elo} title={title} size="lg" />
              <Flag code={profile?.country} size="md" />
            </h2>
            <p className="player-card__sub">
              {countryName(profile?.country) ?? 'No flag chosen'}
              {online ? (
                <span className="player-card__online">
                  <span className="friend-row__dot is-online" aria-hidden="true" />
                  Online now
                </span>
              ) : (
                <span className="player-card__offline">Offline</span>
              )}
            </p>
          </div>
          <button type="button" className="player-card__close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>

        <dl className="player-card__stats">
          <div>
            <dt>Rating</dt>
            <dd>{profile?.elo ?? '—'}</dd>
          </div>
          <div>
            <dt>Title</dt>
            <dd>{title ? title.toUpperCase() : '—'}</dd>
          </div>
          <div>
            <dt>Joined</dt>
            <dd>{joinedLabel(joined)}</dd>
          </div>
        </dl>

        <div className="player-card__actions">
          {relation === 'friend' && onChallenge ? (
            <button
              type="button"
              className="primary-btn"
              disabled={busy}
              onClick={() => onChallenge(userId)}
            >
              Challenge{challengeLabel ? ` · ${challengeLabel}` : ''}
            </button>
          ) : null}
          {relation === 'none' && onAddFriend ? (
            <button
              type="button"
              className="play-action"
              disabled={busy}
              onClick={() => onAddFriend(userId)}
            >
              Add friend
            </button>
          ) : null}
          {relation === 'outgoing' ? (
            <span className="player-card__pending">Friend request sent</span>
          ) : null}
          {relation === 'incoming' && onAccept ? (
            <button
              type="button"
              className="play-action"
              disabled={busy}
              onClick={() => onAccept(userId)}
            >
              Accept request
            </button>
          ) : null}
          {relation === 'friend' && onRemove ? (
            <button
              type="button"
              className="play-action"
              disabled={busy}
              onClick={() => onRemove(userId)}
            >
              Remove friend
            </button>
          ) : null}
        </div>

        {notice ? (
          <p className="player-card__notice" role="status">
            {notice}
          </p>
        ) : null}

        <p className="player-card__note">
          Games and category ratings are stored in the player's own account, so only
          their public rating is shown here.
        </p>
      </section>
    </div>
  );
}

export default PlayerCard;
