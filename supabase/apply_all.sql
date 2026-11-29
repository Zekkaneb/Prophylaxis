create table if not exists public.sync_rows (
  user_id uuid not null references auth.users (id) on delete cascade,
  table_name text not null,
  row_id text not null,
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  deleted boolean not null default false,
  primary key (user_id, table_name, row_id),
  constraint sync_rows_known_table check (
    table_name in (
      'pgn_courses',
      'custom_lessons',
      'line_progress',
      'lesson_progress',
      'saved_reviews',
      'played_games',
      'active_game',
      'puzzle_sets',
      'puzzle_cycles',
      'puzzle_attempts'
    )
  )
);

create index if not exists sync_rows_pull_idx
  on public.sync_rows (user_id, updated_at, table_name);

alter table public.sync_rows enable row level security;

drop policy if exists "sync_rows are private to their owner" on public.sync_rows;
create policy "sync_rows are private to their owner"
  on public.sync_rows
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create or replace function public.push_sync_rows(p_rows jsonb)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  touched integer;
begin
  if auth.uid() is null then
    raise exception 'push_sync_rows requires an authenticated user'
      using errcode = '28000';
  end if;

  with incoming as (
    select
      auth.uid() as user_id,
      r.table_name,
      r.row_id,
      coalesce(r.payload, '{}'::jsonb) as payload,
      least(greatest(r.updated_at, now() - interval '1 day'), now() + interval '5 minutes')
        as updated_at,
      coalesce(r.deleted, false) as deleted
    from jsonb_to_recordset(p_rows) as r(
      table_name text,
      row_id text,
      payload jsonb,
      updated_at timestamptz,
      deleted boolean
    )
  ),
  upserted as (
    insert into public.sync_rows (user_id, table_name, row_id, payload, updated_at, deleted)
    select user_id, table_name, row_id, payload, updated_at, deleted
    from incoming
    on conflict (user_id, table_name, row_id) do update
      set payload = excluded.payload,
          updated_at = excluded.updated_at,
          deleted = excluded.deleted
      where excluded.updated_at > sync_rows.updated_at
    returning 1
  )
  select count(*) into touched from upserted;

  return touched;
end;
$$;

revoke all on function public.push_sync_rows(jsonb) from public, anon;
grant execute on function public.push_sync_rows(jsonb) to authenticated;

create sequence if not exists public.sync_rows_seq as bigint;

alter table public.sync_rows
  add column if not exists updated_seq bigint;

with numbered as (
  select
    user_id,
    table_name,
    row_id,
    row_number() over (order by updated_at, user_id, table_name, row_id) as n
  from public.sync_rows
  where updated_seq is null
)
update public.sync_rows s
   set updated_seq = numbered.n
  from numbered
 where s.user_id = numbered.user_id
   and s.table_name = numbered.table_name
   and s.row_id = numbered.row_id;

select setval(
  'public.sync_rows_seq',
  coalesce((select max(updated_seq) from public.sync_rows), 0) + 1,
  false
);

alter table public.sync_rows alter column updated_seq set not null;
alter table public.sync_rows
  alter column updated_seq set default nextval('public.sync_rows_seq');

drop index if exists public.sync_rows_pull_idx;
create index if not exists sync_rows_pull_idx
  on public.sync_rows (user_id, updated_seq);

create or replace function public.push_sync_rows(p_rows jsonb)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  touched integer;
begin
  if auth.uid() is null then
    raise exception 'push_sync_rows requires an authenticated user'
      using errcode = '28000';
  end if;

  with incoming as (
    select
      auth.uid() as user_id,
      r.table_name,
      r.row_id,
      coalesce(r.payload, '{}'::jsonb) as payload,
      least(greatest(r.updated_at, now() - interval '1 day'), now() + interval '5 minutes')
        as updated_at,
      coalesce(r.deleted, false) as deleted
    from jsonb_to_recordset(p_rows) as r(
      table_name text,
      row_id text,
      payload jsonb,
      updated_at timestamptz,
      deleted boolean
    )
  ),
  upserted as (
    insert into public.sync_rows
      (user_id, table_name, row_id, payload, updated_at, updated_seq, deleted)
    select
      user_id, table_name, row_id, payload, updated_at,
      nextval('public.sync_rows_seq'), deleted
    from incoming
    on conflict (user_id, table_name, row_id) do update
      set payload = excluded.payload,
          updated_at = excluded.updated_at,
          deleted = excluded.deleted,
          updated_seq = nextval('public.sync_rows_seq')
      where excluded.updated_at > sync_rows.updated_at
    returning 1
  )
  select count(*) into touched from upserted;

  return touched;
end;
$$;

revoke all on public.sync_rows from anon;
revoke all on function public.push_sync_rows(jsonb) from public, anon;
grant select, insert, update, delete on public.sync_rows to authenticated;
grant usage, select on sequence public.sync_rows_seq to authenticated;
grant execute on function public.push_sync_rows(jsonb) to authenticated;

alter table public.sync_rows
  drop constraint if exists sync_rows_known_table;

alter table public.sync_rows
  add constraint sync_rows_known_table check (
    table_name in (
      'pgn_courses',
      'custom_lessons',
      'line_progress',
      'lesson_progress',
      'saved_reviews',
      'played_games',
      'active_game',
      'puzzle_sets',
      'puzzle_cycles',
      'puzzle_attempts',
      'woodpecker_sets'
    )
  );

alter table public.sync_rows
  drop constraint if exists sync_rows_known_table;

alter table public.sync_rows
  add constraint sync_rows_known_table check (
    table_name in (
      'pgn_courses',
      'custom_lessons',
      'line_progress',
      'lesson_progress',
      'saved_reviews',
      'played_games',
      'active_game',
      'puzzle_sets',
      'puzzle_cycles',
      'puzzle_attempts',
      'woodpecker_sets',
      'prefs'
    )
  );

alter table public.sync_rows
  drop constraint if exists sync_rows_known_table;

alter table public.sync_rows
  add constraint sync_rows_known_table check (
    table_name in (
      'pgn_courses',
      'custom_lessons',
      'line_progress',
      'lesson_progress',
      'saved_reviews',
      'played_games',
      'active_game',
      'puzzle_sets',
      'puzzle_cycles',
      'puzzle_attempts',
      'woodpecker_sets',
      'prefs',
      'user_ratings'
    )
  );

alter table public.sync_rows
  drop constraint if exists sync_rows_known_table;

alter table public.sync_rows
  add constraint sync_rows_known_table check (
    table_name in (
      'pgn_courses',
      'custom_lessons',
      'line_progress',
      'lesson_progress',
      'saved_reviews',
      'played_games',
      'active_game',
      'puzzle_sets',
      'puzzle_cycles',
      'puzzle_attempts',
      'woodpecker_sets',
      'prefs',
      'user_ratings',
      'user_titles'
    )
  );

create table if not exists public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default 'Player',
  elo integer not null default 1200,
  country text,
  updated_at timestamptz not null default now()
);

create index if not exists profiles_display_name_idx
  on public.profiles (lower(display_name));

alter table public.profiles enable row level security;

drop policy if exists "profiles are readable by signed-in players" on public.profiles;
create policy "profiles are readable by signed-in players"
  on public.profiles
  for select
  to authenticated
  using (true);

drop policy if exists "players write only their own profile" on public.profiles;
create policy "players write only their own profile"
  on public.profiles
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create table if not exists public.friendships (
  id uuid primary key default gen_random_uuid(),
  requester uuid not null references auth.users (id) on delete cascade,
  addressee uuid not null references auth.users (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  constraint friendships_not_self check (requester <> addressee)
);

create unique index if not exists friendships_pair_idx
  on public.friendships (
    least(requester, addressee),
    greatest(requester, addressee)
  );

alter table public.friendships enable row level security;

drop policy if exists "friendships are visible to their two players" on public.friendships;
create policy "friendships are visible to their two players"
  on public.friendships
  for select
  to authenticated
  using (auth.uid() = requester or auth.uid() = addressee);

drop policy if exists "players ask for their own friendships" on public.friendships;
create policy "players ask for their own friendships"
  on public.friendships
  for insert
  to authenticated
  with check (auth.uid() = requester and status = 'pending');

drop policy if exists "the addressee answers a request" on public.friendships;
create policy "the addressee answers a request"
  on public.friendships
  for update
  to authenticated
  using (auth.uid() = addressee)
  with check (auth.uid() = addressee);

drop policy if exists "either player can end it" on public.friendships;
create policy "either player can end it"
  on public.friendships
  for delete
  to authenticated
  using (auth.uid() = requester or auth.uid() = addressee);

create table if not exists public.match_queue (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  code text not null,
  control text not null,
  identity jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists match_queue_control_idx
  on public.match_queue (control, created_at);

alter table public.match_queue enable row level security;

drop policy if exists "a player sees their own queue row" on public.match_queue;
create policy "a player sees their own queue row"
  on public.match_queue
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "a player withdraws their own queue row" on public.match_queue;
create policy "a player withdraws their own queue row"
  on public.match_queue
  for delete
  to authenticated
  using (auth.uid() = user_id);

create or replace function public.find_match(
  p_control text,
  p_identity jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_waiting public.match_queue;
  v_code text;
begin
  if auth.uid() is null then
    raise exception 'find_match requires an authenticated user'
      using errcode = '28000';
  end if;

  delete from public.match_queue
  where created_at < now() - interval '2 minutes';

  delete from public.match_queue where user_id = auth.uid();

  select *
    into v_waiting
    from public.match_queue
   where control = p_control
   order by created_at
   limit 1
     for update skip locked;

  if v_waiting.id is not null then
    delete from public.match_queue where id = v_waiting.id;
    return jsonb_build_object(
      'role', 'guest',
      'code', v_waiting.code,
      'opponent', v_waiting.identity
    );
  end if;

  v_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
  insert into public.match_queue (user_id, code, control, identity)
  values (auth.uid(), v_code, p_control, coalesce(p_identity, '{}'::jsonb));

  return jsonb_build_object('role', 'host', 'code', v_code, 'opponent', null);
end;
$$;

create or replace function public.cancel_match()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.match_queue where user_id = auth.uid();
$$;

revoke all on function public.find_match(text, jsonb) from public, anon;
grant execute on function public.find_match(text, jsonb) to authenticated;
revoke all on function public.cancel_match() from public, anon;
grant execute on function public.cancel_match() to authenticated;

grant usage on schema public to authenticated;

grant select, insert, update, delete on public.profiles to authenticated;
grant select, insert, update, delete on public.friendships to authenticated;
grant select, delete on public.match_queue to authenticated;

grant execute on function public.find_match(text, jsonb) to authenticated;
grant execute on function public.cancel_match() to authenticated;

grant usage on schema public to authenticated;

grant select, insert, update, delete on public.profiles to authenticated;

grant select, insert, update, delete on public.friendships to authenticated;

grant select, delete on public.match_queue to authenticated;

grant execute on function public.find_match(text, jsonb) to authenticated;
grant execute on function public.cancel_match() to authenticated;

alter table public.profiles
  add column if not exists created_at timestamptz not null default now();

create table if not exists public.friend_challenges (
  id uuid primary key default gen_random_uuid(),
  code text not null,
  from_user uuid not null references auth.users (id) on delete cascade,
  to_user uuid not null references auth.users (id) on delete cascade,
  control text not null,
  created_at timestamptz not null default now(),
  constraint friend_challenges_not_self check (from_user <> to_user)
);

create index if not exists friend_challenges_to_idx
  on public.friend_challenges (to_user, created_at desc);

alter table public.friend_challenges enable row level security;

drop policy if exists "a challenge is visible to its two players" on public.friend_challenges;
create policy "a challenge is visible to its two players"
  on public.friend_challenges
  for select
  to authenticated
  using (auth.uid() = from_user or auth.uid() = to_user);

drop policy if exists "players send their own challenges" on public.friend_challenges;
create policy "players send their own challenges"
  on public.friend_challenges
  for insert
  to authenticated
  with check (auth.uid() = from_user);

drop policy if exists "either player clears a challenge" on public.friend_challenges;
create policy "either player clears a challenge"
  on public.friend_challenges
  for delete
  to authenticated
  using (auth.uid() = from_user or auth.uid() = to_user);

grant select, insert, delete on public.friend_challenges to authenticated;

alter table public.match_queue
  add column if not exists refreshed_at timestamptz not null default now();

create or replace function public.publish_room(
  p_code text,
  p_control text,
  p_identity jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'publish_room requires an authenticated user'
      using errcode = '28000';
  end if;

  insert into public.match_queue (user_id, code, control, identity)
  values (
    auth.uid(),
    upper(p_code),
    p_control,
    coalesce(p_identity, '{}'::jsonb)
  )
  on conflict (user_id) do update
    set code = excluded.code,
        control = excluded.control,
        identity = excluded.identity,
        refreshed_at = now();
end;
$$;

create or replace function public.withdraw_room(p_code text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.match_queue
   where user_id = auth.uid()
     and code = upper(p_code);
$$;

create or replace function public.find_match(
  p_control text,
  p_identity jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_waiting public.match_queue;
  v_code text;
begin
  if auth.uid() is null then
    raise exception 'find_match requires an authenticated user'
      using errcode = '28000';
  end if;

  delete from public.match_queue
  where coalesce(refreshed_at, created_at) < now() - interval '3 minutes';

  delete from public.match_queue where user_id = auth.uid();

  select *
    into v_waiting
    from public.match_queue
   where control = p_control
   order by created_at
   limit 1
     for update skip locked;

  if v_waiting.id is not null then
    delete from public.match_queue where id = v_waiting.id;
    return jsonb_build_object(
      'role', 'guest',
      'code', v_waiting.code,
      'opponent', v_waiting.identity
    );
  end if;

  v_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
  insert into public.match_queue (user_id, code, control, identity)
  values (auth.uid(), v_code, p_control, coalesce(p_identity, '{}'::jsonb));

  return jsonb_build_object('role', 'host', 'code', v_code, 'opponent', null);
end;
$$;

revoke all on function public.publish_room(text, text, jsonb) from public, anon;
grant execute on function public.publish_room(text, text, jsonb) to authenticated;
revoke all on function public.withdraw_room(text) from public, anon;
grant execute on function public.withdraw_room(text) to authenticated;
