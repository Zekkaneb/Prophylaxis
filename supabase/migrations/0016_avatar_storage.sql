-- Profile pictures move out of the row and into object storage.
--
-- `profiles.avatar` used to hold the whole 256px JPEG as a `data:` URL. That is
-- bad on every axis: the row is served to every signed-in player (so a
-- leaderboard page carries fifty base64 images), the value is client-written (so
-- any file type can be smuggled through it), and it puts user-uploaded bytes in
-- the same Postgres the app runs on.
--
-- From here on the column holds the public URL of an object in the `avatars`
-- bucket. The object is written by the `upload-avatar` Edge Function, which
-- checks the magic bytes, caps the size and names the file with a random UUID.
--
-- Safe to run more than once.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 65536, array['image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = true,
      file_size_limit = 65536,
      allowed_mime_types = excluded.allowed_mime_types;

-- Every pre-Storage picture is a data URL. They stay on the player's device (the
-- local profile keeps its copy) but leave the public row.
update public.profiles
   set avatar = null,
       updated_at = now()
 where avatar is not null
   and avatar !~ '^https://';

alter table public.profiles drop constraint if exists profiles_avatar_len;
alter table public.profiles drop constraint if exists profiles_avatar_url;
alter table public.profiles
  add constraint profiles_avatar_url
  check (
    avatar is null
    or (
      char_length(avatar) <= 512
      and avatar ~ '^https://[a-z0-9.-]+/storage/v1/object/public/avatars/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|webp)$'
    )
  );

/*
 * No storage policies for writes.
 *
 * The bucket is public to read (that is what a CDN URL means), and the only
 * writer is the Edge Function using the service role. `authenticated` therefore
 * has no INSERT/UPDATE policy on this bucket: an attempt to upload directly with
 * the publishable key is refused before any byte is stored. That is deliberate —
 * opening it "so the client can upload" is exactly the finding this closes.
 */
