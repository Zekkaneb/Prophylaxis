import { useCallback, useEffect, useState } from 'react';
import { countryName } from '../../profile/countries.ts';
import { playerDisplayName } from '../../profile/playerProfile.ts';
import { updatePlayerProfile, usePlayerProfile } from '../../profile/usePlayerProfile.ts';
import { useLobbyPresence } from '../../play/lobbyPresence.ts';
import { syncProfileToAccount } from '../../sync/profileMirror.ts';
import {
  friendUserId,
  loadFriendships,
  removeFriendship,
  respondToRequest,
  sendFriendRequest,
  type FriendLists,
} from '../../sync/friends.ts';
import {
  publishPublicProfile,
  searchPlayers,
  profilesByIds,
  type PublicProfile,
} from '../../sync/profiles.ts';
import { Flag } from '../Flag';
import { CountryPicker } from '../CountryPicker';
import { PlayerCard, type ProfileRelation } from '../PlayerCard';

/**
 * Friends: who is around, who you can add, and who is asking.
 *
 * Three lists share one table (`friendships`), so everything here is a read of
 * that table plus a name lookup in `profiles`. Presence comes from the same
 * lobby channel the online counter uses, which is why "online" here means the
 * app is open rather than "was seen recently".
 */
export function FriendsView() {
  const profile = usePlayerProfile();
  const online = useLobbyPresence();
  const [lists, setLists] = useState<FriendLists | null>(null);
  const [profiles, setProfiles] = useState<Map<string, PublicProfile>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [term, setTerm] = useState('');
  const [results, setResults] = useState<PublicProfile[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  /* The profile card is opened from any row with a name in it: search results,
     requests, friends. */
  const [cardUser, setCardUser] = useState<string | null>(null);
  const [cardNotice, setCardNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const loaded = await loadFriendships();
    setLists(loaded.lists);
    setError(loaded.error);
    if (!loaded.lists) {
      setProfiles(new Map());
      return;
    }
    const ids = [...loaded.lists.friends, ...loaded.lists.incoming, ...loaded.lists.outgoing].map(
      (row) => friendUserId(row, loaded.lists!.me),
    );
    setProfiles(await profilesByIds(ids));
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  /* Keep this player's public row in step with the local profile, so a friend
     searching for them finds today's name and flag. */
  useEffect(() => {
    void publishPublicProfile(profile);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.firstName, profile.lastName, profile.elo, profile.country]);

  const nameOf = (id: string): string =>
    profiles.get(id)?.display_name ?? 'Player';

  const ratingOf = (id: string): number | null => profiles.get(id)?.elo ?? null;

  const flagOf = (id: string): string | null => profiles.get(id)?.country ?? null;

  const relationFor = (id: string): ProfileRelation => {
    if (!lists) return 'none';
    if (lists.friends.some((row) => friendUserId(row, lists.me) === id)) return 'friend';
    if (lists.incoming.some((row) => friendUserId(row, lists.me) === id)) return 'incoming';
    if (lists.outgoing.some((row) => friendUserId(row, lists.me) === id)) return 'outgoing';
    return 'none';
  };

  /* Actions taken from the card report into the card, not the page: the card is
     what the player is looking at. */
  async function cardAction(action: () => Promise<string | null>, success: string) {
    setBusy(true);
    let message: string | null;
    try {
      message = await action();
    } catch {
      message = 'That did not go through. Check the connection and try again.';
    }
    setBusy(false);
    setCardNotice(message ?? success);
    await reload();
  }

  async function run(action: () => Promise<string | null>, success: string) {
    setBusy(true);
    setNotice(null);
    let message: string | null;
    try {
      message = await action();
    } catch {
      message = 'That did not go through. Check the connection and try again.';
    }
    setBusy(false);
    setNotice(message ?? success);
    await reload();
  }

  async function search(event: React.FormEvent) {
    event.preventDefault();
    setSearching(true);
    setSearchError(null);
    const found = await searchPlayers(term, lists?.me ?? null);
    setSearching(false);
    setResults(found.rows);
    setSearchError(found.error);
  }

  function pickCountry(code: string) {
    const next = { ...profile, country: code };
    updatePlayerProfile(next);
    void syncProfileToAccount(next);
    void publishPublicProfile(next);
    setNotice(`You now play under ${countryName(code) ?? code}.`);
  }

  const signedOut = !lists && !error;

  return (
    <div className="friends-view">
      <section className="friends-card friends-card--me">
        <div className="friends-card__head">
          <div>
            <h2>
              {playerDisplayName(profile)}
              {profile.elo ? <span className="friends-card__elo">{profile.elo}</span> : null}
            </h2>
            <p>
              {online.ready
                ? `${online.count} ${online.count === 1 ? 'player' : 'players'} online`
                : 'Checking who is online…'}
            </p>
          </div>
          <div className="friends-country">
            <CountryPicker value={profile.country} onChange={pickCountry} />
          </div>
        </div>
      </section>

      {error ? (
        <p className="play-error" role="alert">
          {error}
        </p>
      ) : null}

      {signedOut ? (
        <section className="friends-card">
          <h2>Sign in to keep a friends list</h2>
          <p className="friends-card__hint">
            Friends are tied to an account so they survive a reload and follow you to
            another device. Open the account menu in the top corner to sign in.
          </p>
        </section>
      ) : null}

      {lists ? (
        <>
          <section className="friends-card">
            <div className="friends-card__head">
              <div>
                <h2>Add a friend</h2>
                <p>Search by the name they play under.</p>
              </div>
            </div>
            <form className="friends-search" onSubmit={search}>
              <input
                type="search"
                value={term}
                placeholder="Player name"
                aria-label="Player name"
                onChange={(event) => setTerm(event.target.value)}
              />
              <button
                type="submit"
                className="play-action"
                disabled={searching || term.trim().length < 2}
              >
                {searching ? 'Searching…' : 'Search'}
              </button>
            </form>
            {searchError ? (
              <p className="play-error" role="alert">
                {searchError}
              </p>
            ) : null}
            {results ? (
              results.length === 0 ? (
                <p className="friends-card__hint">
                  Nobody by that name. Names are the ones players set in their account.
                </p>
              ) : (
                <ul className="friends-list">
                  {results.map((row) => {
                    const already = [...(lists.friends ?? []), ...(lists.outgoing ?? [])].some(
                      (link) => friendUserId(link, lists.me) === row.user_id,
                    );
                    return (
                      <li key={row.user_id} className="friend-row">
                        <Flag code={row.country} size="sm" />
                        <button
                          type="button"
                          className="friend-row__name friend-row__link"
                          onClick={() => {
                            setCardNotice(null);
                            setCardUser(row.user_id);
                          }}
                        >
                          {row.display_name}
                        </button>
                        <span className="friend-row__elo">{row.elo}</span>
                        <button
                          type="button"
                          className="play-action friend-row__action"
                          disabled={busy || already || row.user_id === lists.me}
                          onClick={() =>
                            void run(
                              () => sendFriendRequest(row.user_id),
                              `Request sent to ${row.display_name}.`,
                            )
                          }
                        >
                          {row.user_id === lists.me ? 'You' : already ? 'Requested' : 'Add'}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )
            ) : null}
          </section>

          {lists.incoming.length > 0 ? (
            <section className="friends-card">
              <div className="friends-card__head">
                <div>
                  <h2>Requests</h2>
                  <p>
                    {lists.incoming.length}{' '}
                    {lists.incoming.length === 1 ? 'player wants' : 'players want'} to be
                    friends.
                  </p>
                </div>
              </div>
              <ul className="friends-list">
                {lists.incoming.map((row) => {
                  const id = friendUserId(row, lists.me);
                  return (
                    <li key={row.id} className="friend-row">
                      <Flag code={flagOf(id)} size="sm" />
                      <button
                        type="button"
                        className="friend-row__name friend-row__link"
                        onClick={() => {
                          setCardNotice(null);
                          setCardUser(id);
                        }}
                      >
                        {nameOf(id)}
                      </button>
                      <span className="friend-row__elo">{ratingOf(id) ?? '—'}</span>
                      <span className="friend-row__actions">
                        <button
                          type="button"
                          className="play-action"
                          disabled={busy}
                          onClick={() =>
                            void run(() => respondToRequest(row.id, true), `${nameOf(id)} added.`)
                          }
                        >
                          Accept
                        </button>
                        <button
                          type="button"
                          className="play-action"
                          disabled={busy}
                          onClick={() =>
                            void run(() => respondToRequest(row.id, false), 'Request declined.')
                          }
                        >
                          Decline
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          <section className="friends-card">
            <div className="friends-card__head">
              <div>
                <h2>Friends</h2>
                <p>
                  {lists.friends.length === 0
                    ? 'Nobody yet — search for a name above.'
                    : `${lists.friends.length} ${lists.friends.length === 1 ? 'friend' : 'friends'}, ${
                        lists.friends.filter((row) => online.onlineIds.has(friendUserId(row, lists.me)))
                          .length
                      } online now.`}
                </p>
              </div>
            </div>
            <ul className="friends-list">
              {lists.friends.map((row) => {
                const id = friendUserId(row, lists.me);
                const here = online.onlineIds.has(id);
                return (
                  <li key={row.id} className="friend-row">
                    <span
                      className={`friend-row__dot${here ? ' is-online' : ''}`}
                      aria-label={here ? 'Online' : 'Offline'}
                    />
                    <Flag code={flagOf(id)} size="sm" />
                    <button
                      type="button"
                      className="friend-row__name friend-row__link"
                      onClick={() => {
                        setCardNotice(null);
                        setCardUser(id);
                      }}
                    >
                      {nameOf(id)}
                    </button>
                    <span className="friend-row__elo">{ratingOf(id) ?? '—'}</span>
                    <button
                      type="button"
                      className="play-action friend-row__action"
                      disabled={busy}
                      onClick={() =>
                        void run(() => removeFriendship(row.id), `${nameOf(id)} removed.`)
                      }
                    >
                      Remove
                    </button>
                  </li>
                );
              })}
            </ul>

            {lists.outgoing.length > 0 ? (
              <p className="friends-card__hint">
                Waiting on{' '}
                {lists.outgoing
                  .map((row) => nameOf(friendUserId(row, lists.me)))
                  .join(', ')}
                .
              </p>
            ) : null}
          </section>
        </>
      ) : null}

      {notice ? (
        <p className="friends-notice" role="status">
          {notice}
        </p>
      ) : null}

      {cardUser ? (
        <PlayerCard
          userId={cardUser}
          relation={relationFor(cardUser)}
          online={online.onlineIds.has(cardUser)}
          busy={busy}
          notice={cardNotice}
          onClose={() => {
            setCardUser(null);
            setCardNotice(null);
          }}
          onAddFriend={(id) =>
            void cardAction(async () => sendFriendRequest(id), 'Request sent.')
          }
          onAccept={(id) => {
            const row = lists?.incoming.find((entry) => friendUserId(entry, lists.me) === id);
            if (row) void cardAction(() => respondToRequest(row.id, true), `${nameOf(id)} added.`);
          }}
          onRemove={(id) => {
            const row = lists?.friends.find((entry) => friendUserId(entry, lists.me) === id);
            if (row) void cardAction(() => removeFriendship(row.id), `${nameOf(id)} removed.`);
          }}
        />
      ) : null}
    </div>
  );
}

export default FriendsView;
