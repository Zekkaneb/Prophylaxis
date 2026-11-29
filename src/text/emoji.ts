/**
 * Emoji scrubbing for text the app displays.
 *
 * Study names and chapter names arrive from Lichess with decorations in them
 * ("🏹 The Trompowsky Attack 🏹", "💥Line D…"), and the app's own labels carried
 * a few. The interface is plain text, so every title is passed through here
 * before it is shown or stored.
 *
 * Chess pieces (♔–♟), arrows (← →), tick and cross marks (✓ ✕) and the other
 * typographic glyphs the UI draws with are deliberately kept: they are symbols,
 * not emoji, and the interface is built around them.
 */

/* Pictographs, pictograph tails, modifiers, ZWJ sequences and keycaps. The
   chess block (U+2654–U+265F) is excluded from the symbol ranges on purpose. */
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{2653}\u{2660}-\u{267F}\u{2690}-\u{27BF}\u{2B00}-\u{2BFF}]/gu;

/* A variation selector, a zero-width joiner or a keycap combiner is never text
   on its own either, so the sequences emoji are built from go too. */
const EMOJI_JOINERS = /\u{FE0F}|\u{200D}|\u{20E3}/gu;

/** Removes emoji and the spacing they leave behind. */
export function stripEmoji(text: string): string {
  return text
    .replace(EMOJI, ' ')
    .replace(EMOJI_JOINERS, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}
