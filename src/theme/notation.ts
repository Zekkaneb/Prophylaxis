/**
 * Board-coordinate colours for the active palette.
 *
 * react-chessboard ships one hardcoded pair (`#B58863` on light squares,
 * `#F0D9B5` on dark) chosen for a classic walnut board. The app has eight
 * palettes, so those defaults collide with most of them — pale grey letters on
 * alabaster, cream on sage, and so on.
 *
 * The classic relationship is kept: the file letters and rank numbers are
 * painted in the opposite square's colour — dark glyphs on a light square, light
 * glyphs on a dark one — exactly as a printed board's labels sit on the square
 * they name. Each is only pushed toward whichever of black or white that square
 * can actually contrast with when the opposite colour would be illegible. That
 * matters for mid-tone palettes (alabaster, sage, ice), whose "dark" squares are
 * light enough that no glyph of the other square's colour could be read.
 */

export interface NotationPalette {
  light: string;
  dark: string;
}

export interface NotationColours {
  /** Letters/numbers printed on a light square. */
  onLight: string;
  /** Letters/numbers printed on a dark square. */
  onDark: string;
}

type Rgb = [number, number, number];

/**
 * Contrast floor for the coordinate glyphs.
 *
 * These are 13px labels, but they are decoration rather than text to read: the
 * board itself says which square a piece is on. 3:1 is the WCAG floor for
 * graphical objects (1.4.11), and it is deliberately lower than the 4.5:1 text
 * floor so the opposite-colour pairing survives on palettes whose squares
 * contrast just under it — walnut's own pair is 4.26:1, and nudging the labels
 * away from it there defeats the whole point.
 */
const MIN_CONTRAST = 3;
const STEPS = 10;

function parseHex(hex: string): Rgb | null {
  const value = hex.trim();
  const short = /^#([0-9a-f]{3})$/i.exec(value);
  if (short) {
    const [r, g, b] = short[1].split('');
    return [parseInt(r + r, 16), parseInt(g + g, 16), parseInt(b + b, 16)];
  }
  const long = /^#([0-9a-f]{6})$/i.exec(value);
  if (!long) return null;
  return [
    parseInt(long[1].slice(0, 2), 16),
    parseInt(long[1].slice(2, 4), 16),
    parseInt(long[1].slice(4, 6), 16),
  ];
}

function toHex(rgb: Rgb): string {
  return `#${rgb
    .map((channel) => Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, '0'))
    .join('')}`;
}

function channelLuminance(channel: number): number {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]: Rgb): number {
  return (
    0.2126 * channelLuminance(r) +
    0.7152 * channelLuminance(g) +
    0.0722 * channelLuminance(b)
  );
}

export function contrastRatio(a: string, b: string): number {
  const first = parseHex(a);
  const second = parseHex(b);
  if (!first || !second) return 0;
  const la = luminance(first);
  const lb = luminance(second);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

function mix(from: Rgb, to: Rgb, amount: number): Rgb {
  return [
    from[0] + (to[0] - from[0]) * amount,
    from[1] + (to[1] - from[1]) * amount,
    from[2] + (to[2] - from[2]) * amount,
  ];
}

/** Whichever extreme that background can contrast with better. */
function readableExtreme(background: string): Rgb {
  const white = contrastRatio('#ffffff', background);
  const black = contrastRatio('#000000', background);
  return white >= black ? [255, 255, 255] : [0, 0, 0];
}

/** Pushes `start` toward the readable extreme until the square is legible. */
function readableColour(start: Rgb, background: string): string {
  const extreme = readableExtreme(background);
  if (contrastRatio(toHex(start), background) >= MIN_CONTRAST) return toHex(start);
  for (let step = 1; step <= STEPS; step += 1) {
    const candidate = toHex(mix(start, extreme, step / STEPS));
    if (contrastRatio(candidate, background) >= MIN_CONTRAST) return candidate;
  }
  return toHex(extreme);
}

/** The palette's square colours turned into readable coordinate colours. */
export function notationColours(palette: NotationPalette): NotationColours {
  const light = parseHex(palette.light) ?? [239, 224, 200];
  const dark = parseHex(palette.dark) ?? [138, 95, 66];
  return {
    onLight: readableColour(dark, palette.light),
    onDark: readableColour(light, palette.dark),
  };
}
