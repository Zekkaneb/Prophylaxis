/*
 * A seat that walked away, before anyone knows whether it is coming back.
 *
 * `pagehide` fires for a refresh exactly as it does for a close, so the client
 * cannot settle anything at that moment: a refresh has to be able to come back
 * to the game it just reloaded. It stamps the seat instead.
 *
 *   * the stamp is cleared by that seat's next call of any kind — the reload's
 *     first request, a move, the board's poll;
 *   * once the stamp is older than the grace, the other seat's next poll
 *     settles the game as a forfeit, which `finish_game` records and rates;
 *   * a room nobody ever joined is still retired on the spot, because there is
 *     nothing to wait for.
 *
 * Two columns rather than one: both seats can leave, and the second one to
 * leave must not overwrite the first one's stamp.
 *
 * The service role's table grant from 0019 already covers new columns, and
 * `authenticated` reads the row through its SELECT grant, so no grants change.
 *
 * Safe to run more than once.
 */
alter table public.games add column if not exists white_left_at timestamptz;
alter table public.games add column if not exists black_left_at timestamptz;
