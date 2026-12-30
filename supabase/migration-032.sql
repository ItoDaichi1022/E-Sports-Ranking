-- ============================================================================
-- 差分適用スクリプト 032（031 のあとに。ボットの新しい版を公開する前に実行する）
--
-- 既に schema.sql（＋002〜031）を実行済みのプロジェクトに、あとから入った
-- 変更だけを当てる。Supabaseダッシュボードの SQL Editor に貼り付けて「Run」。
-- 何度実行しても同じ結果になる。
--
-- 新しくプロジェクトを作る場合はこれは不要（schema.sql に取り込み済み）。
--
-- 内容: 大会を作るときと編集するときに、試合の本数（best_of）と決勝の本数
--       （final_best_of）を選べるようにする。ボット専用の関数3つを差し替えるだけで、
--       今ある大会の設定も記録も変わらない。
--
-- 前の版のボットもそのまま動くので、取り消す必要はない。
-- ============================================================================

begin;

-- 設定の確認。本数の項目を足した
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
      when 'best_of', 'final_best_of' then
        -- 9本勝負は、ボットの結果のボタンが1列に収まらない
        if v is null or v !~ '^[1357]$' then
          raise exception '試合の本数は、BO1・BO3・BO5・BO7から選んでください。' using errcode = 'check_violation';
        end if;
        if k = 'best_of' then p_t.best_of := v::int; else p_t.final_best_of := v::int; end if;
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

-- 大会の作成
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

  v_t.best_of           := 3;
  v_t.final_best_of     := 5;
  v_t.third_place_match := false;
  v_t.ranking_opt_in    := true;
  v_t.capacity          := 64;
  v_t := bot_apply_settings(v_t, p_settings);
  if v_t.name is null or v_t.date is null or v_t.entry_deadline is null then
    raise exception '大会名・開催日時・締切を入力してください。' using errcode = 'check_violation';
  end if;

  insert into tournaments (name, date, entry_deadline, capacity, stream_url, best_of, final_best_of,
                           third_place_match, ranking_opt_in, match_type, status, created_by)
    values (v_t.name, v_t.date, v_t.entry_deadline, v_t.capacity, v_t.stream_url, v_t.best_of, v_t.final_best_of,
            v_t.third_place_match, v_t.ranking_opt_in, '1v1', 'draft', v_me)
    returning id into v_t.id;
  -- サイトから作ると tournaments_add_creator_organizer が入れるが、ボットには
  -- ログイン中の選手がいないので、ここで入れる
  insert into tournament_organizers (tournament_id, player_id) values (v_t.id, v_me);
  return v_t.id;
end;
$$;

-- 大会の編集。本数は募集中だけ変えられる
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
     and p_settings ?| array['date', 'entry_deadline', 'capacity', 'best_of', 'final_best_of', 'third_place_match'] then
    raise exception '開催日時・締切・定員・試合の本数・3位決定戦は、募集中だけ変えられます。'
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
      best_of = v_t.best_of, final_best_of = v_t.final_best_of,
      third_place_match = v_t.third_place_match, ranking_opt_in = v_t.ranking_opt_in
    where id = p_tournament_id;
end;
$$;

commit;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- 確認（この結果が画面に出る）。3つとも true なら成功。
-- ---------------------------------------------------------------------------
with f as (
  select oid, prosrc from pg_proc
  where pronamespace = 'public'::regnamespace
    and proname = any(array['bot_apply_settings', 'bot_create_tournament', 'bot_update_tournament'])
)
select
  (select count(*) = 3 and bool_and(prosrc like '%final_best_of%') from f) as "本数を選べる",
  (select bool_and(has_function_privilege('service_role', oid, 'EXECUTE')) from f) as "ボットは使える",
  (select not bool_or(has_function_privilege('anon', oid, 'EXECUTE')
                      or has_function_privilege('authenticated', oid, 'EXECUTE')) from f) as "利用者は使えない";
