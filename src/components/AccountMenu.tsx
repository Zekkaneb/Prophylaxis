import { useEffect, useState, type FormEvent } from 'react';
import { syncProfileToAccount } from '../sync/profileMirror.ts';
import { supabase } from '../sync/client.ts';
import { useSync } from '../sync/useSync.ts';
import {
  normalisePlayerName,
  playerDisplayName,
  playerInitials,
  type PlayerProfile,
} from '../profile/playerProfile.ts';
import { updatePlayerProfile, usePlayerProfile } from '../profile/usePlayerProfile.ts';
import AvatarPicker from './AvatarPicker';
import { CountryPicker } from './CountryPicker';
import { Flag } from './Flag';
import { PlayerNameplate } from './PlayerNameplate';
import { countryName } from '../profile/countries.ts';
import { publishPublicProfile } from '../sync/profiles.ts';
import { useTitleState } from '../play/titleStore.ts';
import { latestRating, useRatingsMap } from '../play/ratingStore.ts';
import './AccountMenu.css';

/**
 * The account corner: one button at the top right of the shell.
 *
 * Signed out it says "Sign in" and opens a panel that can also create an
 * account; signed in it shows the player's initials and opens their details —
 * name, rating, email, password. The panel is an overlay rather than a page, so
 * signing in never loses the game or the study in progress behind it.
 */

type Mode = 'sign-in' | 'create' | 'profile' | 'player';

export interface AccountMenuProps {
  /** `corner` floats over the top right; `rail` sits in the sidebar's actions. */
  variant?: 'corner' | 'rail';
  /** In the rail, the name only shows while the rail is open. */
  collapsed?: boolean;
  /** Opens the full profile view — the card with ratings, graphs and games. */
  onOpenProfile?: () => void;
}

export default function AccountMenu({
  variant = 'corner',
  collapsed = false,
  onOpenProfile,
}: AccountMenuProps = {}) {
  const sync = useSync();
  const profile = usePlayerProfile();

  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>('sign-in');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);

  /* Follow the session: signed in opens the details, signed out the form. */
  useEffect(() => {
    setMode(sync.email ? 'profile' : 'sign-in');
    setError(null);
    setNotice(null);
    if (!sync.email) {
      setPassword('');
      setConfirmPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
    }
  }, [sync.email]);

  /* A provider sign-in can hand us a picture; email accounts use initials. */
  useEffect(() => {
    if (!supabase || !sync.email) {
      setAvatarUrl(null);
      return;
    }
    let cancelled = false;
    void supabase.auth.getSession().then(({ data }) => {
      if (cancelled) return;
      const metadata = data.session?.user.user_metadata ?? {};
      const picture = metadata.avatar_url ?? metadata.picture;
      setAvatarUrl(typeof picture === 'string' && picture ? picture : null);
    });
    return () => {
      cancelled = true;
    };
  }, [sync.email]);

  /* Seed the fields from the profile the boards already show. */
  useEffect(() => {
    if (!open) return;
    setFirstName(profile.firstName);
    setLastName(profile.lastName);

  }, [open, profile]);

  if (!sync.configured) return null;

  const close = () => {
    setOpen(false);
    setError(null);
    setNotice(null);
  };

  const submitAuth = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);

    if (mode === 'create') {
      if (password !== confirmPassword) {
        setBusy(false);
        setError('Those passwords do not match.');
        return;
      }
      const failure = await sync.signUp(email.trim(), password, {
        first_name: normalisePlayerName(firstName),
        last_name: normalisePlayerName(lastName),
        /* The account holds the real rating, not a typed guess. */
        elo: latestRating(ratings),
      });
      setBusy(false);
      if (failure) {
        setError(failure);
        return;
      }
      setPassword('');
      setConfirmPassword('');
      setNotice('Account created. If your project asks for confirmation, confirm by email, then sign in.');
      return;
    }

    const failure = await sync.signIn(email.trim(), password);
    setBusy(false);
    if (failure) {
      setError(failure);
      return;
    }
    setPassword('');
  };

  /* Signed out there is no account row to write, but the name and avatar the
     board prints are local settings — they should not need an account. */
  const saveLocalProfile = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const saved = updatePlayerProfile({
      ...profile,
      firstName: normalisePlayerName(firstName),
      lastName: normalisePlayerName(lastName),
      elo: latestRating(ratings),
    });
    setFirstName(saved.firstName);
    setLastName(saved.lastName);
    setNotice('Player card saved.');
  };

  const saveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);

    /* Built from the stored profile, not from the form alone: the flag and the
       photo are not form fields (the picker saves on click), so listing fields
       here would overwrite them with nothing on every save. */
    const next: PlayerProfile = {
      ...profile,
      firstName: normalisePlayerName(firstName),
      lastName: normalisePlayerName(lastName),
      elo: latestRating(ratings),
    };

    /* Local first: the nameplate updates instantly, online or not. */
    updatePlayerProfile(next);

    const failure = await syncProfileToAccount(next);
    setBusy(false);
    if (failure) {
      setError(failure);
      return;
    }
    setNotice('Profile saved.');
  };

  const changeEmail = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase || busy || !newEmail.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await supabase.auth.updateUser({ email: newEmail.trim() });
    setBusy(false);
    if (result.error) {
      setError(result.error.message);
      return;
    }
    setNewEmail('');
    setNotice('Check the new address for a confirmation link.');
  };

  const changePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase || busy || newPassword.length < 6) return;
    if (newPassword !== confirmNewPassword) {
      setNotice(null);
      setError('Those passwords do not match.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await supabase.auth.updateUser({ password: newPassword });
    setBusy(false);
    if (result.error) {
      setError(result.error.message);
      return;
    }
    setNewPassword('');
    setConfirmNewPassword('');
    setNotice('Password updated.');
  };

  const signOut = async () => {
    setBusy(true);
    await sync.signOut();
    setBusy(false);
    close();
  };

  /* The flag is its own control rather than a form field: choosing one saves
     it at once, locally and to the account, so the next game shows it. */
  const saveCountry = (code: string) => {
    const next: PlayerProfile = { ...profile, country: code };
    updatePlayerProfile(next);
    void syncProfileToAccount(next);
    void publishPublicProfile(next);
    setNotice(`You play under ${countryName(code) ?? code}.`);
  };

  const displayName = playerDisplayName(profile);
  const titleState = useTitleState();
  const ratings = useRatingsMap();
  /* The pill is a face and a full name, signed in or not: the profile is local,
     so the corner already knows who is using this device. Only a brand-new
     profile with no name falls back to the call to action. */
  const nameLabel = displayName || (sync.email ? 'Account' : 'Sign in');
  /* No session, no name and no photo is a brand-new visitor: the corner stays
     the plain call to action instead of showing a placeholder face. */
  const hasIdentity = Boolean(sync.email || displayName || profile.avatar);

  return (
    <div className={`account-corner${variant === 'rail' ? ' account-corner--rail' : ''}`}>
      {variant === 'rail' ? (
        /* In the rail it is one more action: same height, same rhythm, with the
           face where the glyph would be. */
        <button
          type="button"
          className={`nav-item sidenav__action account-rail${open ? ' is-open' : ''}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={nameLabel}
          onClick={() => (open ? close() : setOpen(true))}
          title={
            sync.email
              ? `Signed in as ${sync.email}`
              : 'Sign in, create an account, or edit your player card'
          }
        >
          <span className="account-rail__badge" aria-hidden="true">
            {profile.avatar || avatarUrl ? (
              <img src={profile.avatar ?? avatarUrl ?? ''} alt="" />
            ) : hasIdentity ? (
              playerInitials(profile)
            ) : (
              '♟'
            )}
          </span>
          {collapsed ? null : <em>{nameLabel}</em>}
        </button>
      ) : (
        <button
          type="button"
          className="account-trigger"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => (open ? close() : setOpen(true))}
          title={
            sync.email
              ? `Signed in as ${sync.email}`
              : 'Sign in, create an account, or edit your player card'
          }
        >
          {hasIdentity ? (
            <span className="account-trigger__avatar">
              {profile.avatar || avatarUrl ? (
                <img src={profile.avatar ?? avatarUrl ?? ''} alt="" />
              ) : (
                playerInitials(profile)
              )}
            </span>
          ) : null}
          <span className="account-trigger__name">{nameLabel}</span>
          <Flag code={profile.country} size="sm" className="account-trigger__flag" />
        </button>
      )}

      {open && (
        <>
          <button
            type="button"
            className="account-scrim"
            aria-label="Close account panel"
            onClick={close}
          />
          <section className="account-popover" role="dialog" aria-label="Account">
            <header className="account-popover__head">
              <div>
                <p className="account-eyebrow">{sync.email ? 'Account' : 'Welcome'}</p>
                <h2 className="account-title">
                  {sync.email ? (
                    <>
                      <PlayerNameplate
                        name={displayName}
                        rating={latestRating(ratings)}
                        title={titleState.worn}
                        size="lg"
                      />
                      <Flag code={profile.country} size="md" className="account-title__flag" />
                    </>
                  ) : mode === 'create' ? (
                    'Create account'
                  ) : mode === 'player' ? (
                    'Player card'
                  ) : (
                    'Sign in'
                  )}
                </h2>
                {sync.email && <p className="account-muted">{sync.email}</p>}
              </div>
              <div className="account-popover__actions">
                {onOpenProfile ? (
                  <button
                    type="button"
                    className="account-profile-link"
                    onClick={() => {
                      close();
                      onOpenProfile();
                    }}
                  >
                    View profile
                  </button>
                ) : null}
                <button type="button" className="account-close" onClick={close} aria-label="Close">
                  ✕
                </button>
              </div>
            </header>

            {mode !== 'profile' && (
              <>
                <div className="account-tabs" role="tablist" aria-label="Account mode">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'sign-in'}
                    className={`account-tab ${mode === 'sign-in' ? 'is-active' : ''}`}
                    onClick={() => {
                      setMode('sign-in');
                      setError(null);
                    }}
                  >
                    Sign in
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'create'}
                    className={`account-tab ${mode === 'create' ? 'is-active' : ''}`}
                    onClick={() => {
                      setMode('create');
                      setError(null);
                    }}
                  >
                    Create account
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'player'}
                    className={`account-tab ${mode === 'player' ? 'is-active' : ''}`}
                    onClick={() => {
                      setMode('player');
                      setError(null);
                      setNotice(null);
                    }}
                  >
                    Player card
                  </button>
                </div>

                {mode === 'player' ? (
                  <>
                    <AvatarPicker
                      avatar={profile.avatar}
                      initials={playerInitials(profile)}
                      onChange={(avatar) => updatePlayerProfile({ ...profile, avatar })}
                      onStatus={setNotice}
                    />
                    <form className="account-form" onSubmit={saveLocalProfile}>
                      <div className="account-row">
                        <label className="account-field">
                          <span>First name</span>
                          <input
                            value={firstName}
                            onChange={(event) => setFirstName(event.target.value)}
                            autoComplete="given-name"
                            placeholder="Magnus"
                          />
                        </label>
                        <label className="account-field">
                          <span>Last name</span>
                          <input
                            value={lastName}
                            onChange={(event) => setLastName(event.target.value)}
                            autoComplete="family-name"
                            placeholder="Carlsen"
                          />
                        </label>
                      </div>
                      <label className="account-field">
                        <span>Flag</span>
                        <CountryPicker
                          inline
                          id="player-card-flag"
                          value={profile.country}
                          onChange={saveCountry}
                        />
                      </label>
                      <button type="submit" className="account-submit">
                        Save player card
                      </button>
                      <p className="account-muted">
                        Used on the board, in exported games and against other players. It
                        stays on this device until you sign in.
                      </p>
                    </form>
                  </>
                ) : (
                <form className="account-form" onSubmit={submitAuth}>
                  {mode === 'create' && (
                    <div className="account-row">
                      <label className="account-field">
                        <span>First name</span>
                        <input
                          value={firstName}
                          onChange={(event) => setFirstName(event.target.value)}
                          autoComplete="given-name"
                          placeholder="Magnus"
                        />
                      </label>
                      <label className="account-field">
                        <span>Last name</span>
                        <input
                          value={lastName}
                          onChange={(event) => setLastName(event.target.value)}
                          autoComplete="family-name"
                          placeholder="Carlsen"
                        />
                      </label>
                    </div>
                  )}

                  <label className="account-field">
                    <span>Email</span>
                    <input
                      type="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      autoComplete="email"
                      required
                    />
                  </label>

                  <label className="account-field">
                    <span>Password</span>
                    <input
                      type="password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      autoComplete={mode === 'create' ? 'new-password' : 'current-password'}
                      minLength={6}
                      required
                    />
                  </label>

                  {mode === 'create' && (
                    <label className="account-field">
                      <span>Confirm password</span>
                      <input
                        type="password"
                        value={confirmPassword}
                        onChange={(event) => setConfirmPassword(event.target.value)}
                        autoComplete="new-password"
                        minLength={6}
                        required
                      />
                    </label>
                  )}

                  <button type="submit" className="account-submit" disabled={busy}>
                    {busy ? 'Working…' : mode === 'create' ? 'Create account' : 'Sign in'}
                  </button>
                </form>
                )}
              </>
            )}

            {mode === 'profile' && sync.email && (
              <>
                <AvatarPicker
                  avatar={profile.avatar}
                  initials={playerInitials(profile)}
                  onChange={(avatar) => updatePlayerProfile({ ...profile, avatar })}
                  onStatus={setNotice}
                />

                <form className="account-form" onSubmit={saveProfile}>
                  <div className="account-row">
                    <label className="account-field">
                      <span>First name</span>
                      <input
                        value={firstName}
                        onChange={(event) => setFirstName(event.target.value)}
                        autoComplete="given-name"
                      />
                    </label>
                    <label className="account-field">
                      <span>Last name</span>
                      <input
                        value={lastName}
                        onChange={(event) => setLastName(event.target.value)}
                        autoComplete="family-name"
                      />
                    </label>
                  </div>


                  <label className="account-field">
                    <span>Flag</span>
                    <CountryPicker
                      inline
                      id="account-flag"
                      value={profile.country}
                      onChange={saveCountry}
                    />
                  </label>

                  <button type="submit" className="account-submit" disabled={busy}>
                    Save profile
                  </button>
                </form>

                <form className="account-form account-form--divider" onSubmit={changeEmail}>
                  <label className="account-field">
                    <span>Change email</span>
                    <input
                      type="email"
                      value={newEmail}
                      onChange={(event) => setNewEmail(event.target.value)}
                      placeholder={sync.email}
                      autoComplete="email"
                    />
                  </label>
                  <button
                    type="submit"
                    className="account-secondary"
                    disabled={busy || !newEmail.trim()}
                  >
                    Send confirmation link
                  </button>
                </form>

                <form className="account-form account-form--divider" onSubmit={changePassword}>
                  <label className="account-field">
                    <span>New password</span>
                    <input
                      type="password"
                      value={newPassword}
                      onChange={(event) => setNewPassword(event.target.value)}
                      autoComplete="new-password"
                      minLength={6}
                      placeholder="At least 6 characters"
                    />
                  </label>
                  <label className="account-field">
                    <span>Confirm new password</span>
                    <input
                      type="password"
                      value={confirmNewPassword}
                      onChange={(event) => setConfirmNewPassword(event.target.value)}
                      autoComplete="new-password"
                      minLength={6}
                      placeholder="Repeat it"
                    />
                  </label>
                  <button
                    type="submit"
                    className="account-secondary"
                    disabled={busy || newPassword.length < 6 || confirmNewPassword.length < 6}
                  >
                    Update password
                  </button>
                </form>

                <div className="account-foot">
                  <span className="account-muted">{sync.pending} queued</span>
                  <button type="button" className="account-signout" onClick={() => void signOut()}>
                    Sign out
                  </button>
                </div>
              </>
            )}

            {error ? (
              <p className="account-status is-error" role="alert">
                {error}
              </p>
            ) : notice || sync.message ? (
              <p className="account-status" role="status">
                {notice ?? sync.message}
              </p>
            ) : null}
          </section>
        </>
      )}
    </div>
  );
}
