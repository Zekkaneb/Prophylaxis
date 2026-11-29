/**
 * Accepts the 256px JPEG the app already made in the browser, verifies it is
 * really an image, and stores it in the public `avatars` bucket.
 *
 * Why a function instead of a direct upload:
 *
 *   * Supabase Storage's `allowed_mime_types` trusts the `Content-Type` header.
 *     An attacker can send an HTML file labelled `image/jpeg`; the magic-byte
 *     check below is what actually decides.
 *   * The filename is generated here, never taken from the client, so a name can
 *     not escape its folder or overwrite someone else's picture.
 *   * The bucket has no client write policy (`0016_avatar_storage.sql`), so this
 *     is the only path in.
 *
 * Deploy:  supabase functions deploy upload-avatar
 *
 * The JWT check is the platform's (no `--no-verify-jwt`), and the user is
 * resolved again below so the object's folder is the authenticated account.
 */

import { createClient } from 'npm:@supabase/supabase-js@2';

const BUCKET = 'avatars';
const MAX_BYTES = 64 * 1024;

const cors = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });
}

/** JPEG (FF D8 FF) or WebP (RIFF....WEBP). Nothing else is an avatar. */
function sniffImage(bytes: Uint8Array): 'jpg' | 'webp' | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpg';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'webp';
  }
  return null;
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);

  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anonKey || !serviceKey) {
    return json({ error: 'The function is missing its Supabase environment.' }, 500);
  }

  const authorization = request.headers.get('Authorization') ?? '';
  if (!authorization.toLowerCase().startsWith('bearer ')) {
    return json({ error: 'Sign in first.' }, 401);
  }

  /* Resolve the caller from their own token. Never trust a user id in the body:
     the storage path is derived from this value. */
  const userClient = createClient(url, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: auth, error: authError } = await userClient.auth.getUser();
  if (authError || !auth.user) return json({ error: 'Sign in first.' }, 401);
  const userId = auth.user.id;

  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  /* Ten an hour. The client de-duplicates by picture content, so a player
     changing their photo a few times never comes close; a loop writing objects
     stops at ten. Checked before the base64 is decoded, so a rejected upload
     costs nothing but the counter. */
  const allowance = await admin.rpc('consume_rate_limit', {
    p_user: userId,
    p_action: 'upload-avatar',
    p_limit: 10,
    p_window_seconds: 3600,
  });
  if (allowance.error) {
    console.error('[upload-avatar] rate limiter unavailable', allowance.error.message);
    return json(
      { error: 'Rate limiting is not installed on this account yet. Run supabase/migrations/0017_rate_limits.sql.' },
      503,
    );
  }
  if (allowance.data !== true) {
    return json({ error: 'Too many picture uploads. Try again later.' }, 429);
  }

  let payload: { image?: unknown };
  try {
    payload = await request.json();
  } catch {
    return json({ error: 'Expected a JSON body.' }, 400);
  }

  const image = typeof payload.image === 'string' ? payload.image : '';
  const match = /^data:image\/(?:jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(image);
  if (!match) {
    return json({ error: 'Send a JPEG or WebP data URL.' }, 415);
  }

  let bytes: Uint8Array;
  try {
    const binary = atob(match[1]);
    if (binary.length > MAX_BYTES) return json({ error: 'That picture is too large.' }, 413);
    bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return json({ error: 'That picture could not be read.' }, 400);
  }

  const extension = sniffImage(bytes);
  if (!extension) {
    return json({ error: 'That file is not a JPEG or WebP image.' }, 415);
  }

  const path = `${userId}/${crypto.randomUUID()}.${extension}`;
  const upload = await admin.storage.from(BUCKET).upload(path, bytes, {
    contentType: extension === 'jpg' ? 'image/jpeg' : 'image/webp',
    cacheControl: '31536000',
    upsert: false,
  });
  if (upload.error) {
    console.error('[upload-avatar] upload failed', upload.error.message);
    return json({ error: 'The picture could not be stored.' }, 502);
  }

  /* Immutable filenames mean the old object is now unreferenced. Removing it
     after a successful write keeps one picture per account. */
  try {
    const { data: existing } = await admin.storage.from(BUCKET).list(userId, { limit: 100 });
    const stale = (existing ?? [])
      .map((object) => `${userId}/${object.name}`)
      .filter((name) => name !== path);
    if (stale.length > 0) await admin.storage.from(BUCKET).remove(stale);
  } catch (cause) {
    console.warn('[upload-avatar] could not remove the previous picture', cause);
  }

  const { data: publicUrl } = admin.storage.from(BUCKET).getPublicUrl(path);
  return json({ url: publicUrl.publicUrl });
});
