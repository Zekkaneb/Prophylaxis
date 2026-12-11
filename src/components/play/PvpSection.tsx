import { useEffect, useRef, useState } from 'react';
import type { PvpTimeControl } from '../../play/pvp.ts';
import { shareableAvatar } from '../../play/matchmaking.ts';
import type { ColorChoice } from '../../play/types.ts';
import { useOnlineRoom } from '../../play/pvpOnline.ts';
import {
  clearPvpSession,
  loadPvpSession,
  savePvpSession,
  sessionLabel,
  type PvpSession,
} from '../../play/pvpSession.ts';
import { playerDisplayName } from '../../profile/playerProfile.ts';
import { usePlayerProfile } from '../../profile/usePlayerProfile.ts';
import { refreshRatingsFromServer } from '../../play/ratingStore.ts';
import { PvpOnlineLobby, PvpOnlineRoom } from './PvpOnline';
import { PvpSetupView } from './PvpSetupView';

/**
 * The PvP tab: a lobby, then a board.
 *
 * Only online play lives here. The room sits above the lobby/game switch so the
 * channel that carried the lobby is the one the game uses, and the last room is
 * remembered so a game left halfway can be picked up again by code.
 */
export function PvpSection({
  preferredColor = 'random',
  initialPresetId,
  autoCreate = false,
  matchmaking = false,
  hostCode,
  joinCode,
  openRoom,
  onExit,
  onReview,
}: {
  /** Colour chosen in the New Game split; the host sits White in a room. */
  preferredColor?: ColorChoice;
  /** Clock chosen there, carried into the lobby's presets. */
  initialPresetId?: string;
  /** Online quick-pair: open the room without a second click. */
  autoCreate?: boolean;
  /** Quick pair proper: the server finds a stranger instead of opening a room. */
  matchmaking?: boolean;
  /** Friend challenge this player sent: the room to wait in. */
  hostCode?: string;
  /** Friend challenge this player accepted: the room to join. */
  joinCode?: string;
  /** An Active Games entry: this room is seated and opened without the lobby. */
  openRoom?: PvpSession | null;
  /** Called when a search is abandoned, so the hub can take the screen back. */
  onExit?: () => void;
  /** Sends a finished online game to the Review tab. */
  onReview?: (gameId: string) => void;
} = {}) {
  /* Only the control is kept: holding the room *object* would freeze its
     presence state at the moment the game started, and a rejoin would then
     never see the other seat. */
  const [onlineMatch, setOnlineMatch] = useState<{ control: PvpTimeControl } | null>(null);
  const [resume, setResume] = useState<PvpSession | null>(() => loadPvpSession());
  const room = useOnlineRoom();
  const profile = usePlayerProfile();

  /* Online games are rated by the server, and its broadcast is not the only
     way a result can arrive: a game that ended while this tab was closed, or
     one played on another device, reaches only `player_ratings`. Ask the
     server what this account now holds, so the lobby's nameplate and the
     rating card print the paid number rather than an older local copy. */
  useEffect(() => {
    void refreshRatingsFromServer();
  }, []);

  const rejoin = (session: PvpSession) => {
    savePvpSession(session);
    room.rejoin(session.code, session.role, session.control, {
      name: playerDisplayName(profile) || 'Player',
      elo: profile.elo,
      avatar: shareableAvatar(profile.avatar),
      country: profile.country ?? null,
    });
    setOnlineMatch({ control: session.control });
    window.scrollTo({ top: 0 });
  };

  /* An Active Games entry names the room to pick up: seat it and open the board,
     instead of asking for a code and a clock that the room already has. */
  const openedRef = useRef(false);
  useEffect(() => {
    if (!openRoom || openedRef.current) return;
    openedRef.current = true;
    rejoin(openRoom);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRoom]);

  if (onlineMatch) {
    return (
      <PvpOnlineRoom
        room={room}
        control={onlineMatch.control}
        onReview={onReview}
        onExit={() => {
          room.leave();
          setOnlineMatch(null);
          setResume(loadPvpSession());
        }}
      />
    );
  }

  return (
    <PvpSetupView
      preferredColor={preferredColor}
      initialPresetId={initialPresetId}
      resume={
        resume
          ? {
              code: resume.code,
              label: sessionLabel(resume.control),
              side: resume.role === 'host' ? 'White' : 'Black',
              onRejoin: () => rejoin(resume),
              onDismiss: () => {
                clearPvpSession();
                setResume(null);
              },
            }
          : null
      }
      online={(control, color) =>
        control ? (
          <PvpOnlineLobby
            room={room}
            control={control}
            color={color}
            autoCreate={autoCreate}
            matchmaking={matchmaking}
            hostCode={hostCode}
            joinCode={joinCode}
            onCancelSearch={onExit}
            onStart={(args) => {
              setOnlineMatch(args);
              setResume(null);
              window.scrollTo({ top: 0 });
            }}
          />
        ) : null
      }
    />
  );
}

export default PvpSection;
