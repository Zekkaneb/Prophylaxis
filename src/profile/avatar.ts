import { AVATAR_MAX_LENGTH } from './playerProfile.ts';
import { supabase, syncConfigured } from '../sync/client.ts';

/**
 * Turns a picked file into the profile's picture: a centred square crop,
 * scaled to 256px and encoded as JPEG. Doing the resize here — not in the
 * browser's upload path — keeps the stored profile a few kilobytes instead of
 * several megabytes, and squares off portrait phone photos so the circle stays
 * a face.
 */

const AVATAR_SIZE = 256;
const AVATAR_QUALITY = 0.86;

export class AvatarError extends Error {}

export async function fileToAvatar(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new AvatarError('That file is not an image.');
  }

  const image = await loadImage(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = AVATAR_SIZE;
    canvas.height = AVATAR_SIZE;

    const context = canvas.getContext('2d');
    if (!context) throw new AvatarError('This browser could not prepare the picture.');

    const scale = Math.max(AVATAR_SIZE / image.naturalWidth, AVATAR_SIZE / image.naturalHeight);
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    context.drawImage(image, (AVATAR_SIZE - width) / 2, (AVATAR_SIZE - height) / 2, width, height);

    const dataUrl = canvas.toDataURL('image/jpeg', AVATAR_QUALITY);
    if (dataUrl.length > AVATAR_MAX_LENGTH) {
      throw new AvatarError('That picture is too detailed — try a smaller one.');
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(image.src);
  }
}

/**
 * Where the last data URL was stored, and the CDN URL it became.
 *
 * `publishPublicProfile` runs whenever a friends or online screen opens, and
 * re-uploading the same picture each time would be a pointless write (and a
 * pointless round trip). The digest makes the check content-addressed, so a new
 * crop uploads and an unchanged one does not.
 */
const UPLOAD_CACHE_KEY = 'opening-lab.avatar-upload.v1';

interface UploadCache {
  digest: string;
  url: string;
}

function readUploadCache(): UploadCache | null {
  try {
    const raw = window.localStorage.getItem(UPLOAD_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UploadCache> | null;
    if (!parsed || typeof parsed.digest !== 'string' || typeof parsed.url !== 'string') {
      return null;
    }
    return { digest: parsed.digest, url: parsed.url };
  } catch {
    return null;
  }
}

function writeUploadCache(entry: UploadCache): void {
  try {
    window.localStorage.setItem(UPLOAD_CACHE_KEY, JSON.stringify(entry));
  } catch {
    /* private mode: the next publish uploads again */
  }
}

async function digestOf(value: string): Promise<string> {
  try {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    /* No SubtleCrypto (an insecure origin): a cheap, collision-resistant enough
       key — the length plus both ends of the string. */
    return `${value.length}:${value.slice(0, 48)}:${value.slice(-48)}`;
  }
}

/**
 * Turns the local picture into a stored avatar URL.
 *
 * The function does the checking that matters (magic bytes, size, a random
 * filename inside the caller's own folder); this side only de-duplicates. A
 * failure returns null rather than throwing: a missing picture is a cosmetic
 * loss, and the profile still publishes under its name and flag.
 */
export async function uploadAvatar(image: string): Promise<string | null> {
  if (!image) return null;

  /* A profile pulled from another device can already hold the bucket URL. */
  if (image.startsWith('https://')) return image;
  if (!image.startsWith('data:image/')) return null;
  if (!syncConfigured || !supabase) return null;

  const digest = await digestOf(image);
  const cached = readUploadCache();
  if (cached?.digest === digest) return cached.url;

  try {
    const { data, error } = await supabase.functions.invoke('upload-avatar', {
      body: { image },
    });
    if (error) return null;
    const url = (data as { url?: unknown } | null)?.url;
    if (typeof url !== 'string' || !url.startsWith('https://')) return null;
    writeUploadCache({ digest, url });
    return url;
  } catch {
    return null;
  }
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new AvatarError('That picture could not be read.'));
    };
    image.src = url;
  });
}
