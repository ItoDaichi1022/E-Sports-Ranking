-- ============================================================================
-- 差分適用スクリプト 029（028 を実行してから）
--
-- 既に schema.sql（＋002〜028）を実行済みのプロジェクトに、あとから入った
-- 変更だけを当てる。Supabaseダッシュボードの SQL Editor に貼り付けて「Run」。
-- 何度実行しても同じ結果になる。
--
-- 新しくプロジェクトを作る場合はこれは不要（schema.sql に取り込み済み）。
--
-- 内容（大会の操作をDiscordへ移す準備。サイトの動きは変わらない）:
--   1. 大会の終了時刻を記録する（チャンネルを7日後に片づけるため）
--   2. ボット専用の関数を足す（大会の作成・編集・中止、結果の修正・確定、片づけ）
-- ============================================================================

begin;

alter table tournaments add column if not exists finished_at timestamptz;

-- ---------------------------------------------------------------------------
-- Discordからの大会の運営（作成・編集・中止・結果の修正・確定）
--
-- 大会の操作はすべてDiscordで行い、サイトは記録を見せるだけにする。そのための、
-- 運営の操作の書き込み口。
-- ---------------------------------------------------------------------------

-- 終了した時刻。チャンネルを片づける時期（終了の7日後）を決めるのに使う。
-- サイトから確定・取り消しをしても合うように、トリガで入れる。
create or replace function touch_tournament_finished_at() returns trigger
  language plpgsql
  set search_path = public
as $$
begin
  if new.status <> 'finished' then
    new.finished_at := null;
  elsif new.finished_at is null then
    new.finished_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists tournaments_finished_at_trigger on tournaments;
create trigger tournaments_finished_at_trigger
  before insert or update of status on tournaments
  for each row execute function touch_tournament_finished_at();

-- 大会の設定を確かめて、渡された項目だけを差し替えた行を返す（保存はしない）。
-- 作成と編集で同じ確認を通すため、ここにまとめてある。
-- 項目: name, date, entry_deadline, capacity, stream_url, third_place_match, ranking_opt_in
-- 日時は時差つきのISO形式だけ受け付ける（時差が無いと9時間ずれて保存されるため）。
create or replace function bot_apply_settings(p_t tournaments, p_settings jsonb) returns tournaments
  language plpgsql
  stable
  set search_path = public
as $$
declare
  k text;
  v text;
begin
  for k, v in select * from jsonb_each_text(p_settings) loop
    v := btrim(v);
    case k
      when 'name' then
        p_t.name := regexp_replace(coalesce(v, ''), '\s+', ' ', 'g');
        if char_length(p_t.name) not between 1 and 80 then
          raise exception '大会名は1〜80文字で入力してください。' using errcode = 'check_violation';
        end if;
      when 'date', 'entry_deadline' then
        if v is null or v !~ '^\d{4}-\d\d-\d\dT\d\d:\d\d.*(Z|[+-]\d\d:\d\d)$' then
          raise exception '日時が正しくありません。' using errcode = 'check_violation';
        end if;
        begin
          if k = 'date' then p_t.date := v; else p_t.entry_deadline := v; end if;
        exception when data_exception then
          raise exception '日時が正しくありません。' using errcode = 'check_violation';
        end;
        if v::timestamptz <= now() then
          raise exception '開催日時と締切は、これからの日時にしてください。'
            using errcode = 'check_violation';
        end if;
      when 'capacity' then
        -- 空なら上限の64人
        if coalesce(v, '') = '' then v := '64'; end if;
        if v !~ '^\d{1,3}$' or v::int not between 2 and 64 then
          raise exception '定員は2〜64の数字で入力してください。' using errcode = 'check_violation';
        end if;
        p_t.capacity := v::int;
      when 'stream_url' then
        p_t.stream_url := nullif(v, '');
        if p_t.stream_url !~* '^https?://[^\s/]+\S*$' or char_length(v) > 500 then
          raise exception '配信元は https:// から始まるURLで入力してください。'
            using errcode = 'check_violation';
        end if;
      when 'third_place_match' then p_t.third_place_match := coalesce(v::boolean, false);
      when 'ranking_opt_in'    then p_t.ranking_opt_in    := coalesce(v::boolean, true);
      else
        raise exception '変更できない項目です（%）。', k using errcode = 'check_violation';
    end case;
  end loop;

  if p_settings ?| array['date', 'entry_deadline'] and p_t.entry_deadline > p_t.date then
    raise exception '締切は、開催日時より前にしてください。' using errcode = 'check_violation';
  end if;
  return p_t;
end;
$$;

-- 同時に開ける大会は1人1つまで（サイト運営は制限なし）。
-- 選手の行を押さえるので、2回同時に押しても両方は通らない。
create or replace function bot_check_open_limit(p_player_id uuid) returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_role text;
begin
  select role into v_role from players where id = p_player_id for update;
  if v_role not in ('admin', 'owner') and exists (
    select 1 from tournaments
    where created_by = p_player_id and status in ('recruiting', 'running')
  ) then
    raise exception '同時に開ける大会は1つまでです。いまの大会が終わってから作ってください。'
      using errcode = 'check_violation';
  end if;
end;
$$;

-- 大会を作る。この時点では準備中（draft）で、サイトには出ない。
-- ボットはこのあとチャンネルを作り、bot_open_tournament で公開する。
-- チャンネル作りに失敗したら bot_delete_tournament で取り消すこと。
create or replace function bot_create_tournament(p_discord_id text, p_settings jsonb) returns uuid
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_me uuid := bot_player(p_discord_id);
  v_t  tournaments;
begin
  perform bot_check_open_limit(v_me);

  v_t.third_place_match := false;
  v_t.ranking_opt_in    := true;
  v_t.capacity          := 64;
  v_t := bot_apply_settings(v_t, p_settings);
  if v_t.name is null or v_t.date is null or v_t.entry_deadline is null then
    raise exception '大会名・開催日時・締切を入力してください。' using errcode = 'check_violation';
  end if;

  insert into tournaments (name, date, entry_deadline, capacity, stream_url,
                           third_place_match, ranking_opt_in, match_type, status, created_by)
    values (v_t.name, v_t.date, v_t.entry_deadline, v_t.capacity, v_t.stream_url,
            v_t.third_place_match, v_t.ranking_opt_in, '1v1', 'draft', v_me)
    returning id into v_t.id;
  -- サイトから作ると tournaments_add_creator_organizer が入れるが、ボットには
  -- ログイン中の選手がいないので、ここで入れる
  insert into tournament_organizers (tournament_id, player_id) values (v_t.id, v_me);
  return v_t.id;
end;
$$;

-- チャンネルとエントリーの投稿ができたので、募集を始める（ここでサイトにも出る）。
create or replace function bot_open_tournament(
  p_tournament_id uuid, p_discord_id text, p_channel_id text, p_entry_message_id text
) returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_me uuid := bot_organizer(p_tournament_id, p_discord_id);
begin
  -- 作った時点から公開までの間に、別の大会を開いていることがある
  perform bot_check_open_limit(v_me);
  update tournaments set status = 'recruiting'
    where id = p_tournament_id and status = 'draft' and match_type = '1v1';
  if not found then
    raise exception '準備中の大会ではありません。' using errcode = 'check_violation';
  end if;
  insert into discord_tournaments (tournament_id, channel_id, entry_message_id)
    values (p_tournament_id, p_channel_id, p_entry_message_id);
end;
$$;

-- 大会の編集。p_settings には変える項目だけを入れる（項目は bot_apply_settings を参照）。
create or replace function bot_update_tournament(
  p_tournament_id uuid, p_discord_id text, p_settings jsonb
) returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_t tournaments;
  v_n int;
begin
  perform bot_organizer(p_tournament_id, p_discord_id);
  select * into v_t from tournaments where id = p_tournament_id for update;
  if v_t.id is null then
    raise exception '大会が見つかりません。' using errcode = 'no_data_found';
  end if;
  if v_t.match_type = '2v2' then
    raise exception 'チーム戦の大会はDiscordでは編集できません。' using errcode = 'check_violation';
  end if;
  if v_t.status not in ('draft', 'recruiting')
     and p_settings ?| array['date', 'entry_deadline', 'capacity', 'third_place_match'] then
    raise exception '開催日時・締切・定員・三位決定戦は、募集中だけ変えられます。'
      using errcode = 'check_violation';
  end if;

  v_t := bot_apply_settings(v_t, p_settings);
  select count(*) into v_n from tournament_entries where tournament_id = p_tournament_id;
  if p_settings ? 'capacity' and v_t.capacity < v_n then
    raise exception '既に%人がエントリーしているため、定員を%人にはできません。', v_n, v_t.capacity
      using errcode = 'check_violation';
  end if;

  update tournaments set
      name = v_t.name, date = v_t.date, entry_deadline = v_t.entry_deadline,
      capacity = v_t.capacity, stream_url = v_t.stream_url,
      third_place_match = v_t.third_place_match, ranking_opt_in = v_t.ranking_opt_in
    where id = p_tournament_id;
end;
$$;

-- 大会の中止（削除）。エントリー・対戦表・試合の記録も一緒に消える。
-- 終わった大会は参加者全員の記録なので、消せるのはサイト運営だけ。
-- 戻り値は片づけるチャンネルのID（無ければ null）。ボットが続けて削除する。
create or replace function bot_delete_tournament(p_tournament_id uuid, p_discord_id text) returns text
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_me      uuid := bot_organizer(p_tournament_id, p_discord_id);
  v_status  text;
  v_channel text;
begin
  -- 結果の書き込みと同じ順番（対戦表→大会）で押さえ、互いに待ち合うのを防ぐ
  perform 1 from brackets where tournament_id = p_tournament_id for update;
  select status into v_status from tournaments where id = p_tournament_id for update;
  if v_status is null then
    raise exception '大会が見つかりません。' using errcode = 'no_data_found';
  end if;
  if v_status = 'finished'
     and not exists (select 1 from players where id = v_me and role in ('admin', 'owner')) then
    raise exception '終わった大会を消せるのは、サイトの運営だけです。'
      using errcode = 'insufficient_privilege';
  end if;

  select channel_id into v_channel from discord_tournaments
    where tournament_id = p_tournament_id and channel_deleted_at is null;
  delete from tournaments where id = p_tournament_id;
  return v_channel;
end;
$$;

-- 確定した試合を未確定に戻した対戦表を返す。その勝敗で先に進んだ枠を空け、
-- 先の試合も確定していればそれも戻す（js/bracket.js の editMatch と同じ内容）。
create or replace function bot_clear_match_json(p_data jsonb, p_match_id text) returns jsonb
  language plpgsql
  immutable
  set search_path = public
as $$
declare
  v_m    jsonb;
  v_path text[];
  v_next record;
begin
  select m.j, array['rounds', (r.ord - 1)::text, 'matches', (m.ord - 1)::text] into v_m, v_path
    from jsonb_array_elements(p_data->'rounds') with ordinality r(j, ord),
         jsonb_array_elements(r.j->'matches') with ordinality m(j, ord)
    where m.j->>'id' = p_match_id;
  if v_m is null or not (v_m->>'confirmed')::boolean then
    return p_data;
  end if;

  p_data := jsonb_set(p_data, v_path, v_m || '{"winnerId": null, "loserId": null, "score": null,
    "confirmed": false, "isBye": false, "isWalkover": false}');

  -- 準決勝は、勝者を決勝へ、敗者を三位決定戦へ送っている
  for v_next in
    select n.slot, array['rounds', (r.ord - 1)::text, 'matches', (m.ord - 1)::text] as path, n.id
      from (values (v_m->>'nextMatchId', v_m->>'nextSlot'),
                   (v_m->>'loserNextMatchId', v_m->>'loserNextSlot')) n(id, slot),
           jsonb_array_elements(p_data->'rounds') with ordinality r(j, ord),
           jsonb_array_elements(r.j->'matches') with ordinality m(j, ord)
      where m.j->>'id' = n.id
  loop
    p_data := jsonb_set(p_data, v_next.path || ('player' || v_next.slot || 'Id'), 'null');
    p_data := bot_clear_match_json(p_data, v_next.id);
  end loop;
  return p_data;
end;
$$;

-- 最終順位をエントリーに書く（js/bracket.js の finalPlacements と同じ内容）。
-- 優勝=1、準優勝=2、ベスト4=4 …。三位決定戦があれば3位と4位に分かれる。
create or replace function bot_save_placements(p_tournament_id uuid) returns void
  language sql
  security definer
  set search_path = public
as $$
  with m as (
    select r.j, r.ri, coalesce((r.j->>'isThirdPlace')::boolean, false) as third,
           (b.data->>'bracketSize')::int as size, jsonb_array_length(b.data->'rounds') as total
    from brackets b,
         lateral (select x.j, (rr.ord - 1)::int as ri
                  from jsonb_array_elements(b.data->'rounds') with ordinality rr(j, ord),
                       jsonb_array_elements(rr.j->'matches') x(j)) r
    where b.tournament_id = p_tournament_id
  ), places as (
    select j->>'winnerId' as id, case when third then 3 else 1 end as depth
      from m where ri = total - 1
    union all
    select j->>'loserId', case when third then 4 else size / (2 ^ ri)::int end
      from m
      -- 三位決定戦があるなら、準決勝で負けた時点では順位が決まらない
      where third or ri <> total - 2 or not exists (select 1 from m where third)
  )
  update tournament_entries e
    set placement = (select depth from places p where p.id = e.player_id::text)
    where e.tournament_id = p_tournament_id;
$$;

-- 運営による結果の入力と修正。まだ結果の無い試合にも、確定した試合にも使う。
--   p_winner_id が null   … 結果を取り消して、試合前に戻す
--   p_loser_games が null … 不戦勝
-- 勝者が変わると、その先で終わっていた試合も取り消しになる。取り消しが出るときは、
-- p_allow_clear が真でない限り 55006 を返して何もしない。ボットは確認を出し、
-- 押されたら真で呼び直すこと。戻り値は、取り消しになった先の試合のID。
create or replace function bot_set_result(
  p_tournament_id uuid, p_match_id uuid, p_discord_id text,
  p_winner_id uuid, p_loser_games int, p_allow_clear boolean default false
) returns uuid[]
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_me      uuid := bot_organizer(p_tournament_id, p_discord_id);
  v_t       tournaments;
  v_old     jsonb;
  v_new     jsonb;
  v_m       jsonb;
  v_same    boolean;
  v_need    int;
  v_score   text;
  v_cleared uuid[];
begin
  select data into v_old from brackets where tournament_id = p_tournament_id for update;
  select * into v_t from tournaments where id = p_tournament_id;
  v_m := bracket_match(p_tournament_id, p_match_id);
  if v_m is null then
    raise exception '対象の試合が見つかりません。' using errcode = 'no_data_found';
  end if;
  if v_t.status not in ('running', 'finished') or v_t.match_type = '2v2' then
    raise exception 'この大会の結果は入力できません。' using errcode = 'check_violation';
  end if;
  if (v_m->>'isBye')::boolean or v_m->>'player1Id' is null or v_m->>'player2Id' is null then
    raise exception '対戦相手がそろっていない試合です。' using errcode = 'check_violation';
  end if;
  if p_winner_id is null and not (v_m->>'confirmed')::boolean then
    raise exception 'この試合はまだ確定していません。' using errcode = 'check_violation';
  end if;
  if p_winner_id::text not in (v_m->>'player1Id', v_m->>'player2Id') then
    raise exception '勝者は対戦カードから選んでください。' using errcode = 'check_violation';
  end if;

  -- 必要な勝ち数の決め方は bot_report_result と同じ
  v_need := (case when bracket_round_index(p_tournament_id, p_match_id)
                       = jsonb_array_length(v_old->'rounds') - 1
                   and not coalesce((v_m->>'isThirdPlace')::boolean, false)
                  then v_t.final_best_of else v_t.best_of end + 1) / 2;
  if p_loser_games < 0 or p_loser_games >= v_need then
    raise exception 'ゲームカウントが正しくありません。' using errcode = 'check_violation';
  end if;
  if p_loser_games is not null then
    v_score := case when p_winner_id::text = v_m->>'player1Id'
                    then v_need || '-' || p_loser_games else p_loser_games || '-' || v_need end;
  end if;

  v_same := (v_m->>'confirmed')::boolean and coalesce(v_m->>'winnerId' = p_winner_id::text, false);
  if v_same then
    -- 勝者が同じなら、先の試合には影響しない。この試合の書き直しだけで済む
    v_new := v_old;
  else
    v_new := bot_clear_match_json(v_old, p_match_id::text);
    select coalesce(array_agg((o->>'id')::uuid), '{}') into v_cleared
      from jsonb_path_query(v_old, '$.rounds[*].matches[*] ? (@.confirmed == true)') o
      where o->>'id' <> p_match_id::text
        and exists (select 1 from jsonb_path_query(v_new,
                      '$.rounds[*].matches[*] ? (@.confirmed == false)') n
                    where n->>'id' = o->>'id');
    if cardinality(v_cleared) > 0 and not coalesce(p_allow_clear, false) then
      raise exception 'この修正をすると、先の試合（%件）の結果も取り消されます。',
        cardinality(v_cleared) using errcode = 'object_in_use';
    end if;
    update brackets set data = v_new where tournament_id = p_tournament_id;
  end if;

  delete from matches where tournament_id = p_tournament_id
    and (id = p_match_id or id = any(v_cleared));
  if p_winner_id is not null then
    perform bot_save_result(p_tournament_id, v_m, p_winner_id, v_score);
    select data into v_new from brackets where tournament_id = p_tournament_id;
  end if;

  -- 返事待ちの不戦勝の申請は、この試合と、顔ぶれが変わった試合の分を取り下げる
  update walkover_requests w set resolved_at = now(), resolved_by = v_me, approved = false
    where w.tournament_id = p_tournament_id and w.resolved_at is null
      and (w.match_id = p_match_id or exists (
        select 1
        from jsonb_path_query(v_old, '$.rounds[*].matches[*]') o
        join jsonb_path_query(v_new, '$.rounds[*].matches[*]') n on n->>'id' = o->>'id'
        where o->>'id' = w.match_id::text
          and (o->>'player1Id', o->>'player2Id') is distinct from (n->>'player1Id', n->>'player2Id')));

  -- 終わった大会を直したとき。全試合が埋まったままなら順位を付け直し、
  -- 埋まっていない試合ができたら進行中に戻す
  if v_t.status = 'finished' then
    if jsonb_path_exists(v_new, '$.rounds[*].matches[*] ? (@.confirmed == false)') then
      update tournaments set status = 'running' where id = p_tournament_id;
      update tournament_entries set placement = null where tournament_id = p_tournament_id;
    else
      perform bot_save_placements(p_tournament_id);
    end if;
  end if;
  return coalesce(v_cleared, '{}');
end;
$$;

-- 大会の結果を確定する。最終順位を書いて、大会を終了にする。
create or replace function bot_finish_tournament(p_tournament_id uuid, p_discord_id text) returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_data jsonb;
begin
  perform bot_organizer(p_tournament_id, p_discord_id);
  select data into v_data from brackets where tournament_id = p_tournament_id for update;
  if not exists (select 1 from tournaments where id = p_tournament_id
                 and status = 'running' and match_type is distinct from '2v2') then
    raise exception '進行中の大会ではありません。' using errcode = 'check_violation';
  end if;
  if v_data is null
     or jsonb_path_exists(v_data, '$.rounds[*].matches[*] ? (@.confirmed == false)') then
    raise exception 'まだ終わっていない試合があります。' using errcode = 'check_violation';
  end if;
  perform bot_save_placements(p_tournament_id);
  update tournaments set status = 'finished' where id = p_tournament_id;
end;
$$;

-- 片づけるチャンネルの一覧（大会の終了から7日）。
-- ボットはDiscord側で消せたら bot_channel_deleted を呼ぶ。
create or replace function bot_due_channel_deletions()
  returns table (tournament_id uuid, channel_id text)
  language sql
  security definer
  stable
  set search_path = public
as $$
  select d.tournament_id, d.channel_id
  from discord_tournaments d join tournaments t on t.id = d.tournament_id
  where d.channel_deleted_at is null
    and t.status = 'finished' and t.finished_at <= now() - interval '7 days';
$$;

create or replace function bot_channel_deleted(p_tournament_id uuid) returns void
  language sql
  security definer
  set search_path = public
as $$
  update discord_tournaments set channel_deleted_at = now()
    where tournament_id = p_tournament_id and channel_deleted_at is null;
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

-- APIに新しい列と関数をすぐ認識させる
notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- 確認（この結果が画面に出る）。3つとも true なら成功。
-- ---------------------------------------------------------------------------
with f as (
  select oid from pg_proc
  where pronamespace = 'public'::regnamespace
    and proname = any(array['bot_apply_settings', 'bot_check_open_limit', 'bot_create_tournament',
                       'bot_open_tournament', 'bot_update_tournament', 'bot_delete_tournament',
                       'bot_clear_match_json', 'bot_save_placements', 'bot_set_result',
                       'bot_finish_tournament', 'bot_due_channel_deletions', 'bot_channel_deleted'])
)
select
  count(*) = 12                                               as "関数がそろっている",
  bool_and(has_function_privilege('service_role', oid, 'EXECUTE'))  as "ボットは使える",
  not bool_or(has_function_privilege('anon', oid, 'EXECUTE')
              or has_function_privilege('authenticated', oid, 'EXECUTE')) as "利用者は使えない"
from f;
