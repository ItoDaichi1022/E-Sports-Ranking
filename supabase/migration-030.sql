-- ============================================================================
-- 差分適用スクリプト 030（028・029 を実行してから）
--
-- 既に schema.sql（＋002〜029）を実行済みのプロジェクトに、あとから入った
-- 変更だけを当てる。Supabaseダッシュボードの SQL Editor に貼り付けて「Run」。
-- 何度実行しても同じ結果になる。
--
-- 新しくプロジェクトを作る場合はこれは不要（schema.sql に取り込み済み）。
--
-- 内容（ボット専用の操作を足す。サイトの動きは変わらない）:
--   1. 参加者を外す（再エントリーを断ることもできる）
--   2. 大会の運営を増やす・外す
--   3. 1回戦の組み合わせを入れ替える
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- Discordからの大会の運営（参加者を外す・運営を増やす・組み合わせの入れ替え）
-- ---------------------------------------------------------------------------

-- 運営が外して、再エントリーも断った選手。無いと、外してもすぐ入り直せてしまう。
create table if not exists bot_entry_blocks (
  tournament_id uuid not null references tournaments(id) on delete cascade,
  player_id     uuid not null references players(id) on delete cascade,
  blocked_by    uuid references players(id) on delete set null,
  created_at    timestamptz not null default now(),
  primary key (tournament_id, player_id)
);
alter table bot_entry_blocks enable row level security;
revoke all on bot_entry_blocks from anon, authenticated;
grant all on bot_entry_blocks to service_role;

-- 断った選手のエントリーを止める。サイトからのエントリーにも効くよう、トリガで見る。
create or replace function check_entry_block() returns trigger
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  if exists (select 1 from bot_entry_blocks
             where tournament_id = new.tournament_id and player_id = new.player_id) then
    raise exception 'この大会にはエントリーできません。運営に確認してください。'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists entries_block_trigger on tournament_entries;
create trigger entries_block_trigger
  before insert on tournament_entries
  for each row execute function check_entry_block();

-- 参加者を外す。p_block が真なら、この大会への再エントリーも断る。
-- 外したら true、もともと入っていなければ false（その場合も p_block は効く）。
-- 締め切ったあとは表が決まっているので外せない。来ない人は不戦勝にする（bot_set_result）。
create or replace function bot_remove_entry(
  p_tournament_id uuid, p_discord_id text, p_player_id uuid, p_block boolean default false
) returns boolean
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_me     uuid := bot_organizer(p_tournament_id, p_discord_id);
  v_status text;
begin
  select status into v_status from tournaments where id = p_tournament_id for update;
  if v_status is distinct from 'recruiting' then
    raise exception '参加者を外せるのは募集中だけです。来ない人の試合は不戦勝にしてください。'
      using errcode = 'check_violation';
  end if;
  if p_block then
    insert into bot_entry_blocks (tournament_id, player_id, blocked_by)
      values (p_tournament_id, p_player_id, v_me)
      on conflict do nothing;
  end if;
  delete from tournament_entries
    where tournament_id = p_tournament_id and player_id = p_player_id;
  return found;
end;
$$;

-- 再エントリーの禁止を解く。解いたら true、禁止していなければ false。
create or replace function bot_unblock_entry(
  p_tournament_id uuid, p_discord_id text, p_player_id uuid
) returns boolean
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  perform bot_organizer(p_tournament_id, p_discord_id);
  delete from bot_entry_blocks
    where tournament_id = p_tournament_id and player_id = p_player_id;
  return found;
end;
$$;

-- 大会の運営を足す。足す相手はDiscordで選ぶので、Discord IDで受け取る。
-- 足したら true、既に運営なら false。
create or replace function bot_add_organizer(
  p_tournament_id uuid, p_discord_id text, p_target_discord_id text
) returns boolean
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_target uuid;
begin
  perform bot_organizer(p_tournament_id, p_discord_id);
  select id into v_target from players
    where discord_id = p_target_discord_id and banned_at is null;
  if v_target is null then
    raise exception 'その人は運営にできません（選手登録がまだか、利用停止中です）。'
      using errcode = 'check_violation';
  end if;
  insert into tournament_organizers (tournament_id, player_id)
    values (p_tournament_id, v_target)
    on conflict do nothing;
  return found;
end;
$$;

-- 大会の運営から外す。大会を作った人は外せない（サイトと同じ）。
create or replace function bot_remove_organizer(
  p_tournament_id uuid, p_discord_id text, p_player_id uuid
) returns boolean
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  perform bot_organizer(p_tournament_id, p_discord_id);
  if exists (select 1 from tournaments
             where id = p_tournament_id and created_by = p_player_id) then
    raise exception '大会を作った人は、運営から外せません。' using errcode = 'check_violation';
  end if;
  delete from tournament_organizers
    where tournament_id = p_tournament_id and player_id = p_player_id;
  return found;
end;
$$;

-- 1回戦の組み合わせで、2人の位置を入れ替える（js/bracket.js の swapBracketEntrants と
-- 同じ内容）。試合のIDは変えない。1回戦が始まったあとはできない。
create or replace function bot_swap_entrants(
  p_tournament_id uuid, p_discord_id text, p_player_a uuid, p_player_b uuid
) returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_data   jsonb;
  v_status text;
  v_new    jsonb;
  v_m      record;
  v_winner text;
begin
  perform bot_organizer(p_tournament_id, p_discord_id);
  select data into v_data from brackets where tournament_id = p_tournament_id for update;
  select status into v_status from tournaments
    where id = p_tournament_id and match_type is distinct from '2v2';
  if v_data is null or v_status is distinct from 'running' then
    raise exception '組み合わせを変えられる大会ではありません。' using errcode = 'check_violation';
  end if;
  if exists (select 1 from tournament_rounds
             where tournament_id = p_tournament_id and started_at is not null)
     or exists (select 1 from matches where tournament_id = p_tournament_id) then
    raise exception '試合が始まっているため、組み合わせは変えられません。'
      using errcode = 'check_violation';
  end if;
  if p_player_a is not distinct from p_player_b then
    raise exception '違う2人を選んでください。' using errcode = 'check_violation';
  end if;
  if (select count(*) from jsonb_array_elements(v_data->'rounds'->0->'matches') m,
             lateral (values (m->>'player1Id'), (m->>'player2Id')) s(id)
      where s.id in (p_player_a::text, p_player_b::text)) <> 2 then
    raise exception '選んだ人が対戦表に見つかりません。' using errcode = 'no_data_found';
  end if;

  -- 1回戦は2人を入れ替え、2回戦からは枠を空にする。結果はすべて未確定に戻す
  -- （ここまでに付いているのは、相手のいない不戦勝だけ）
  select jsonb_set(v_data, '{rounds}', jsonb_agg(jsonb_set(r.j, '{matches}', (
      select jsonb_agg(m.j || '{"winnerId": null, "loserId": null, "score": null,
                 "confirmed": false, "isBye": false, "isWalkover": false}'
               || case when r.ord > 1 then '{"player1Id": null, "player2Id": null}'::jsonb
                  else (select jsonb_object_agg(k, case m.j->>k
                               when p_player_a::text then to_jsonb(p_player_b)
                               when p_player_b::text then to_jsonb(p_player_a)
                               else m.j->k end)
                        from unnest(array['player1Id', 'player2Id']) k) end
               order by m.ord)
      from jsonb_array_elements(r.j->'matches') with ordinality m(j, ord))) order by r.ord))
    into v_new
    from jsonb_array_elements(v_data->'rounds') with ordinality r(j, ord);

  -- 相手のいない人を、あらためて2回戦へ進める
  for v_m in
    select m.j, m.ord - 1 as i
    from jsonb_array_elements(v_new->'rounds'->0->'matches') with ordinality m(j, ord)
    where (m.j->>'player1Id' is null) <> (m.j->>'player2Id' is null)
  loop
    v_winner := coalesce(v_m.j->>'player1Id', v_m.j->>'player2Id');
    v_new := apply_match_result_json(v_new, (v_m.j->>'id')::uuid, v_winner::uuid, null, null);
    v_new := jsonb_set(v_new, array['rounds', '0', 'matches', v_m.i::text, 'isBye'], 'true');
  end loop;

  update brackets set data = v_new where tournament_id = p_tournament_id;
end;
$$;

-- 実行できるのはボットだけ。新しい関数には利用者の実行権限が自動で付くので、
-- 名前が bot_ で始まる関数をまとめて閉じる。
do $$
declare
  f regprocedure;
begin
  for f in select oid::regprocedure from pg_proc
           where pronamespace = 'public'::regnamespace and proname like 'bot\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

commit;

-- APIに新しい表と関数をすぐ認識させる
notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- 確認（この結果が画面に出る）。4つとも true なら成功。
-- ---------------------------------------------------------------------------
with f as (
  select oid from pg_proc
  where pronamespace = 'public'::regnamespace
    and proname = any(array['bot_remove_entry', 'bot_unblock_entry', 'bot_add_organizer',
                            'bot_remove_organizer', 'bot_swap_entrants'])
)
select
  count(*) = 5                                                      as "関数がそろっている",
  bool_and(has_function_privilege('service_role', oid, 'EXECUTE'))  as "ボットは使える",
  not bool_or(has_function_privilege('anon', oid, 'EXECUTE')
              or has_function_privilege('authenticated', oid, 'EXECUTE')) as "利用者は使えない",
  not (has_table_privilege('anon', 'bot_entry_blocks', 'SELECT,INSERT,UPDATE,DELETE')
       or has_table_privilege('authenticated', 'bot_entry_blocks', 'SELECT,INSERT,UPDATE,DELETE'))
                                                                    as "利用者は表を読めない"
from f;
