-- Checks for the hardening migrations (0013–0019).
--
-- Paste this into the Supabase SQL editor after applying them. Every row is a
-- boolean `ok`; anything false is a real problem and the name says which.
-- Read-only: it reads catalogues and grants, never rows.
--
-- Expected output: all `ok = true` (the Realtime rows are true when the
-- `realtime.messages` table exists and its policies were created).

select 'profiles: client UPDATE revoked' as check_name,
       not has_table_privilege('authenticated', 'public.profiles', 'UPDATE') as ok

union all
select 'profiles: client INSERT revoked',
       not has_table_privilege('authenticated', 'public.profiles', 'INSERT')

union all
select 'profiles: client DELETE revoked',
       not has_table_privilege('authenticated', 'public.profiles', 'DELETE')

union all
select 'profiles: publish_profile is callable',
       has_function_privilege(
         'authenticated', 'public.publish_profile(text, text, text)', 'EXECUTE'
       )

union all
select 'profiles: rating range constraint exists',
       exists (
         select 1 from pg_constraint
          where conrelid = 'public.profiles'::regclass
            and conname = 'profiles_rating_range'
       )

union all
select 'profiles: avatar must be a bucket URL',
       exists (
         select 1 from pg_constraint
          where conrelid = 'public.profiles'::regclass
            and conname = 'profiles_avatar_url'
       )

union all
select 'profiles: no data-URL avatars left',
       not exists (
         select 1 from public.profiles
          where avatar is not null and avatar !~ '^https://'
       )

union all
select 'friendships: client UPDATE revoked',
       not has_table_privilege('authenticated', 'public.friendships', 'UPDATE')

union all
select 'friendships: accept_friend_request is callable',
       has_function_privilege(
         'authenticated', 'public.accept_friend_request(uuid)', 'EXECUTE'
       )

union all
select 'sync_rows: payload cap installed',
       exists (
         select 1 from pg_constraint
          where conrelid = 'public.sync_rows'::regclass
            and conname = 'sync_rows_payload_size'
       )

union all
select 'ratings: clients can read the ladder',
       has_table_privilege('authenticated', 'public.player_ratings', 'SELECT')

union all
select 'ratings: clients cannot write the ladder',
       not has_table_privilege('authenticated', 'public.player_ratings', 'INSERT')
       and not has_table_privilege('authenticated', 'public.player_ratings', 'UPDATE')

union all
select 'games: row level security on',
       (select relrowsecurity from pg_class where oid = 'public.games'::regclass)

union all
select 'games: clients cannot write directly',
       not has_table_privilege('authenticated', 'public.games', 'INSERT')
       and not has_table_privilege('authenticated', 'public.games', 'UPDATE')

union all
select 'games: the game server can read a room',
       has_table_privilege('service_role', 'public.games', 'SELECT')

union all
select 'games: the game server can write a move',
       has_table_privilege('service_role', 'public.games', 'UPDATE')

union all
select 'games: the game server can read the seats',
       has_table_privilege('service_role', 'public.game_members', 'SELECT')

union all
select 'games: finish_game is server-only',
       not has_function_privilege(
         'authenticated', 'public.finish_game(uuid, text, text)', 'EXECUTE'
       )

union all
select 'games: membership helper exists',
       exists (
         select 1 from pg_proc
          where proname = 'is_game_member'
            and pronamespace = 'public'::regnamespace
       )

union all
select 'rate limits: table exists with row level security on',
       coalesce(
         (select c.relrowsecurity from pg_class c
           where c.oid = to_regclass('public.rate_limits')),
         false
       )

union all
select 'rate limits: clients cannot read their counters',
       coalesce(
         (select not has_table_privilege('authenticated', c.oid, 'SELECT')
            from pg_class c
           where c.oid = to_regclass('public.rate_limits')),
         false
       )

union all
select 'rate limits: consume_rate_limit is server-only',
       coalesce(
         (select not has_function_privilege('authenticated', p.oid, 'EXECUTE')
            from pg_proc p
           where p.pronamespace = 'public'::regnamespace
             and p.proname = 'consume_rate_limit'
           limit 1),
         false
       )

union all
select 'realtime: private rooms are policied',
       coalesce(
         (select count(*) from pg_policies
           where schemaname = 'realtime' and tablename = 'messages'
             and policyname in (
               'game members receive their room',
               'game members send to their room'
             )) = 2,
         false
       )

order by check_name;
