-- ============================================================================
-- 差分適用スクリプト 027
--
-- 既に schema.sql（＋002〜026）を実行済みのプロジェクトに、あとから入った
-- 変更だけを当てる。Supabaseダッシュボードの SQL Editor に貼り付けて「Run」。
-- 何度実行しても同じ結果になる。
--
-- 新しくプロジェクトを作る場合はこれは不要（schema.sql に取り込み済み）。
--
-- 【先にサイトのコードを公開してから実行すること】このスクリプトは players の
-- 「全列まとめて読む権限」を外す。古い js/auth.js は全列を読むので、逆の順だと
-- 新しいコードが出るまでのあいだ、ログイン中の人が自分の選手行を読めなくなる。
--
-- 内容:
--   1. 選手に Discord ID（players.discord_id）を持たせる。値は誰にも見せない
--   2. アカウントの無い選手（ボットが登録した選手）に、本人がDiscordで
--      ログインしたとき自動でつなぐ
--   3. 選手の統合・アカウントの対応付けを discord_id に対応させる
--   4. 三位決定戦のある大会で、選手が準決勝の結果を入れても敗者が
--      三位決定戦へ進まない不具合の修正
--
-- 既存の選手の discord_id は埋めない（全員消してから始め直すため）。
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. 列と権限
-- ---------------------------------------------------------------------------

-- 文字列で持つ。桁が大きく、JavaScriptの数値にすると末尾が丸められて別人になる。
alter table players add column if not exists discord_id text;

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conrelid = 'players'::regclass and conname = 'players_discord_id_key') then
    alter table players add constraint players_discord_id_key unique (discord_id);
  end if;
  if not exists (select 1 from pg_constraint
                 where conrelid = 'players'::regclass and conname = 'players_discord_id_format') then
    alter table players add constraint players_discord_id_format
      check (discord_id ~ '^[0-9]{15,20}$');
  end if;
end $$;

comment on column players.discord_id is
  'DiscordのユーザーID。非公開。Discordログインで確認できた値か、ボット（service_role）の書き込みだけで決まる。';

-- 読める列を1つずつ挙げる形に変え、discord_id だけを外す。
-- RLSは「どの行か」しか絞れないので、列を隠すのは GRANT の仕事になる。
--
-- 【players に列を足したら、ここにも足すこと】足さないと画面から読めない
-- （42501 になる）。逆に discord_id は決して足さないこと。
-- insert / update の GRANT は元から列ごとなので、discord_id は書き込めない。
revoke select on players from anon, authenticated;
grant select (id, user_id, display_name, past_names, game_account_id, bio, avatar_url,
              main_characters, sns_x, sns_twitch, sns_youtube, role, created_at,
              banned_at, banned_by, search_text)
  on players to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Discord ID の確認と、選手への自動のつなぎ込み
-- ---------------------------------------------------------------------------

-- そのアカウントの、Discordログインで確認できたID。Discordで入っていなければ null。
--
-- 【user_metadata から取らないこと】あちらは本人がブラウザから書き換えられるので、
-- 他人のIDを名乗れてしまう。auth.identities はログインの処理だけが書く。
-- 【利用者に実行させないこと】他人の user_id を渡せば、その人のIDが読めてしまう。
create or replace function discord_id_of_user(p_user_id uuid) returns text
  language sql
  security definer
  stable
  set search_path = public
as $$
  select i.provider_id
  from auth.identities i
  where i.user_id = p_user_id and i.provider = 'discord'
  order by i.created_at
  limit 1;
$$;

revoke all on function discord_id_of_user(uuid) from public, anon, authenticated;

-- サイトで選手登録したとき、確認済みの Discord ID を自動で入れる。
-- 同じIDの選手が既にいれば重複不可の制約で止まるので、二重には作られない。
create or replace function players_fill_discord_id() returns trigger
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  if new.discord_id is null and new.user_id is not null then
    new.discord_id := discord_id_of_user(new.user_id);
  end if;
  return new;
end;
$$;

drop trigger if exists players_fill_discord_id_trigger on players;
create trigger players_fill_discord_id_trigger
  before insert on players
  for each row execute function players_fill_discord_id();

-- ログインした人に、同じ Discord ID の選手（ボットが登録した行）をつなぐ。
-- 戻り値はその人の選手ID。つなぐ相手がいなければ null（＝これから選手登録）。
--
-- 引数は取らない。IDを渡せる形にすると、他人のIDを名乗って乗っ取れてしまう。
-- 既に別のアカウントがつながっている行には触らない。
create or replace function claim_discord_player() returns uuid
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_player  uuid;
  v_discord text;
begin
  v_player := current_player_id();
  if auth.uid() is null or v_player is not null then
    return v_player;
  end if;

  v_discord := discord_id_of_user(auth.uid());
  if v_discord is null then
    return null;
  end if;

  update players set user_id = auth.uid()
    where discord_id = v_discord and user_id is null
    returning id into v_player;
  return v_player;
end;
$$;

revoke all on function claim_discord_player() from public, anon;
grant execute on function claim_discord_player() to authenticated;

-- ---------------------------------------------------------------------------
-- 3. 運営の操作を discord_id に対応させる
-- ---------------------------------------------------------------------------

create or replace function admin_link_player_account(target_player_id uuid, target_user_id uuid)
  returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_discord text;
begin
  if not is_admin() then
    raise exception '運営権限が必要です。' using errcode = 'insufficient_privilege';
  end if;

  -- Discordアカウント1つを1人として扱う。別の Discord ID が入っている選手へは
  -- つながない（IDとアカウントが食い違い、本人がログインできなくなるため）。
  v_discord := discord_id_of_user(target_user_id);
  if exists (select 1 from players
             where id = target_player_id and discord_id <> v_discord) then
    raise exception 'この選手には別のDiscordアカウントが登録されています。'
      using errcode = 'check_violation';
  end if;

  -- user_id も discord_id もUNIQUEなので、同じアカウントが他の行を掴んでいたら先に外す
  update players set user_id = null, discord_id = null
    where user_id = target_user_id and id <> target_player_id;

  update players
     set user_id = target_user_id, discord_id = coalesce(v_discord, discord_id)
   where id = target_player_id;
end;
$$;

create or replace function admin_merge_players(source_player_id uuid, target_player_id uuid)
  returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  src players%rowtype;
begin
  if not is_admin() then
    raise exception '運営権限が必要です。' using errcode = 'insufficient_privilege';
  end if;
  if source_player_id = target_player_id then
    raise exception '統合元と統合先が同じです。' using errcode = 'check_violation';
  end if;

  select * into src from players where id = source_player_id;
  if not found then
    raise exception '統合元の選手が見つかりません。' using errcode = 'no_data_found';
  end if;

  if exists (select 1 from matches where winner_id = source_player_id or loser_id = source_player_id) then
    raise exception '統合元に試合記録があるため統合できません。戦績が失われます。' using errcode = 'check_violation';
  end if;

  delete from tournament_entries where player_id = source_player_id;
  delete from players where id = source_player_id;

  update players set
    -- 統合元にアカウントが無い（ボットが登録した行）ときは、統合先のものを残す。
    -- ただし Discord ID が入れ替わる場合は、古いアカウントも一緒に外す ──
    -- 残すと、新しいIDの本人がログインしてもつながらない（外せば自動でつながる）。
    user_id         = case when src.discord_id <> discord_id then src.user_id
                           else coalesce(src.user_id, user_id) end,
    discord_id      = coalesce(src.discord_id, discord_id),
    game_account_id = coalesce(src.game_account_id, game_account_id),
    bio             = coalesce(src.bio, bio),
    main_characters = case when array_length(src.main_characters, 1) is null
                           then main_characters else src.main_characters end,
    sns_x           = coalesce(src.sns_x, sns_x),
    sns_twitch      = coalesce(src.sns_twitch, sns_twitch),
    sns_youtube     = coalesce(src.sns_youtube, sns_youtube)
  where id = target_player_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. 三位決定戦へ敗者を送る
--
-- 準決勝の試合には、敗者の送り先（loserNextMatchId / loserNextSlot）が入っている
-- （js/bracket.js の createBracketFromSlots）。運営がブラウザで確定したときは
-- applyWinner が両方へ送るが、選手の入力が通るこの関数は勝者しか送っていなかった。
-- ---------------------------------------------------------------------------

create or replace function apply_match_result_json(
  p_data     jsonb,
  p_match_id uuid,
  p_winner   uuid,
  p_loser    uuid,
  p_score    text
) returns jsonb
  language plpgsql
  immutable
as $$
declare
  v_rounds          jsonb := '[]'::jsonb;
  v_round           jsonb;
  v_matches         jsonb;
  v_match           jsonb;
  v_next_id         text;
  v_next_slot       int;
  v_loser_next_id   text;
  v_loser_next_slot int;
begin
  -- 勝者と敗者をどの枠へ送るかを先に調べる。決勝には勝者の送り先が無く、
  -- 敗者の送り先があるのは、三位決定戦を行う大会の準決勝だけ。
  select m->>'nextMatchId', (m->>'nextSlot')::int,
         m->>'loserNextMatchId', (m->>'loserNextSlot')::int
    into v_next_id, v_next_slot, v_loser_next_id, v_loser_next_slot
  from jsonb_array_elements(p_data->'rounds') r,
       jsonb_array_elements(r->'matches') m
  where m->>'id' = p_match_id::text;

  for v_round in select * from jsonb_array_elements(p_data->'rounds') loop
    v_matches := '[]'::jsonb;

    for v_match in select * from jsonb_array_elements(v_round->'matches') loop
      if v_match->>'id' = p_match_id::text then
        v_match := v_match || jsonb_build_object(
          'winnerId',   p_winner,
          'loserId',    p_loser,
          'score',      p_score,
          'confirmed',  true,
          'isBye',      false,
          'isWalkover', false
        );
      elsif v_next_id is not null and v_match->>'id' = v_next_id then
        v_match := v_match || jsonb_build_object(
          case when v_next_slot = 1 then 'player1Id' else 'player2Id' end, p_winner
        );
      elsif v_loser_next_id is not null and v_match->>'id' = v_loser_next_id then
        v_match := v_match || jsonb_build_object(
          case when v_loser_next_slot = 1 then 'player1Id' else 'player2Id' end, p_loser
        );
      end if;

      v_matches := v_matches || jsonb_build_array(v_match);
    end loop;

    v_rounds := v_rounds || jsonb_build_array(jsonb_set(v_round, '{matches}', v_matches));
  end loop;

  return jsonb_set(p_data, '{rounds}', v_rounds);
end;
$$;

commit;

-- APIに新しい関数と権限をすぐ認識させる
notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- 確認（この結果が画面に出る）。4つとも true なら成功。
-- ---------------------------------------------------------------------------
select
  not has_column_privilege('anon',          'players', 'discord_id', 'SELECT')        as "ゲストは読めない",
  not has_column_privilege('authenticated', 'players', 'discord_id', 'SELECT')        as "ログイン中の人も読めない",
  not has_column_privilege('authenticated', 'players', 'discord_id', 'INSERT,UPDATE') as "利用者は書き込めない",
  has_column_privilege('service_role',      'players', 'discord_id', 'SELECT')        as "ボットは読める";
