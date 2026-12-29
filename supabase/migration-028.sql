-- ============================================================================
-- 差分適用スクリプト 028
--
-- 既に schema.sql（＋002〜027）を実行済みのプロジェクトに、あとから入った
-- 変更だけを当てる。Supabaseダッシュボードの SQL Editor に貼り付けて「Run」。
-- 何度実行しても同じ結果になる。
--
-- 新しくプロジェクトを作る場合はこれは不要（schema.sql に取り込み済み）。
--
-- 内容（Discordボットの土台。サイトの動きは変わらない）:
--   1. 大会に「何ゲームの試合か」を持たせる（ふだんBO3、決勝だけBO5）
--   2. ボット専用の表を3つ足す（チャンネル・送った通知・不戦勝の申請）
--   3. ボット専用の関数を足す（登録・エントリー・締切・回戦の開始・結果・催促）
-- ============================================================================

begin;

alter table tournaments add column if not exists best_of       int not null default 3;
alter table tournaments add column if not exists final_best_of int not null default 5;

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conrelid = 'tournaments'::regclass and conname = 'tournaments_best_of_check') then
    alter table tournaments add constraint tournaments_best_of_check
      check (best_of in (1, 3, 5, 7, 9) and final_best_of in (1, 3, 5, 7, 9));
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Discordボットの土台
--
-- ボット（Cloudflare Workers）は service_role の鍵でつなぐ。この鍵はRLSを素通りする
-- ので、「募集中か」「停止中でないか」「当事者か」といった確認はすべてこの節の関数が
-- 持つ。ボットからテーブルへ直接書かず、必ずここを通すこと。
--
-- 【利用者には一切実行させないこと】操作した人を p_discord_id で受け取るため、
-- 利用者が呼べると他人になりすませてしまう。ボットは、Discordが署名した通知に
-- 入っている利用者IDだけを渡す。
--
-- エラーの文は、ボットがそのままDiscordに返せる日本語にしてある。
-- 対象は個人戦だけ。チーム戦（2v2）は受け付けない。
-- ---------------------------------------------------------------------------

-- 大会とDiscordのつながり。大会ごとに専用チャンネルを1つ作る。
-- この行がある大会だけがボットの担当で、無い大会には自動の締切も催促も働かない。
create table if not exists discord_tournaments (
  tournament_id      uuid primary key references tournaments(id) on delete cascade,
  channel_id         text not null unique,
  -- エントリーのボタンを付けた投稿。締め切ったらボタンを外すために覚えておく
  entry_message_id   text,
  created_at         timestamptz not null default now(),
  -- チャンネルを片づけた時刻。null ならまだDiscordに残っている
  channel_deleted_at timestamptz,
  constraint discord_tournaments_id_format check (
    channel_id ~ '^[0-9]{15,20}$' and entry_message_id ~ '^[0-9]{15,20}$'
  )
);

-- 送った通知の記録。ボットの定期処理が重なっても、同じ通知を2回送らないため。
-- base_at は回戦の開始時刻。開始を取り消してやり直したら、催促もやり直しになる。
create table if not exists bot_notices (
  tournament_id uuid not null references tournaments(id) on delete cascade,
  kind          text not null,
  -- 何についての通知か（試合IDや回戦の番号）。大会全体への通知は空文字
  target        text not null default '',
  base_at       timestamptz not null default '-infinity',
  sent_at       timestamptz not null default now(),
  primary key (tournament_id, kind, target, base_at)
);

-- 不戦勝の申請。選手が出し、運営が認めて初めて結果になる。
create table if not exists walkover_requests (
  id            uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references tournaments(id) on delete cascade,
  match_id      uuid not null,
  requester_id  uuid not null references players(id) on delete cascade,
  created_at    timestamptz not null default now(),
  -- null なら返事待ち
  resolved_at   timestamptz,
  resolved_by   uuid references players(id) on delete set null,
  approved      boolean
);

-- 返事待ちの申請は1試合に1つだけ。断られたあとの出し直しはできる
create unique index if not exists walkover_requests_open_uniq
  on walkover_requests (tournament_id, match_id) where resolved_at is null;

-- 3つともボット専用。サイトの利用者には読ませも書かせもしない
alter table discord_tournaments enable row level security;
alter table bot_notices         enable row level security;
alter table walkover_requests   enable row level security;
revoke all on discord_tournaments, bot_notices, walkover_requests from anon, authenticated;
grant all on discord_tournaments, bot_notices, walkover_requests to service_role;

-- Discord IDから選手を引く。いない人・利用停止中の人はここで止める。
create or replace function bot_player(p_discord_id text) returns uuid
  language plpgsql
  security definer
  stable
  set search_path = public
as $$
declare
  v_id     uuid;
  v_banned timestamptz;
begin
  select id, banned_at into v_id, v_banned from players where discord_id = p_discord_id;
  if v_id is null then
    raise exception '選手登録がまだです。先に登録してください。' using errcode = 'no_data_found';
  end if;
  if v_banned is not null then
    raise exception '利用停止中のため操作できません。' using errcode = 'insufficient_privilege';
  end if;
  return v_id;
end;
$$;

-- その大会の運営であることを確かめて、選手IDを返す（is_tournament_admin のボット版）。
create or replace function bot_organizer(p_tournament_id uuid, p_discord_id text) returns uuid
  language plpgsql
  security definer
  stable
  set search_path = public
as $$
declare
  v_id uuid := bot_player(p_discord_id);
begin
  if not exists (select 1 from players where id = v_id and role in ('admin', 'owner'))
     and not exists (select 1 from tournament_organizers
                     where tournament_id = p_tournament_id and player_id = v_id) then
    raise exception 'この操作は大会の運営だけができます。' using errcode = 'insufficient_privilege';
  end if;
  return v_id;
end;
$$;

-- 選手名を整える。改行や続いた空白は1つの空白にまとめる。
create or replace function bot_clean_name(p_name text) returns text
  language plpgsql
  immutable
  set search_path = public
as $$
declare
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
begin
  if char_length(v_name) not between 1 and 32 then
    raise exception '名前は1〜32文字で入力してください。' using errcode = 'check_violation';
  end if;
  return v_name;
end;
$$;

-- Discord内での新規登録。既に登録済みならその選手をそのまま返す（名前は変えない）。
create or replace function bot_register_player(p_discord_id text, p_name text) returns uuid
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  if not exists (select 1 from players where discord_id = p_discord_id) then
    insert into players (discord_id, display_name)
      values (p_discord_id, bot_clean_name(p_name))
      on conflict (discord_id) do nothing;
  end if;
  return bot_player(p_discord_id);
end;
$$;

-- 名前の変更。出ている大会の1回戦が始まってから、その大会が終わるまでは変えられない。
create or replace function bot_rename_player(p_discord_id text, p_name text) returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_id   uuid := bot_player(p_discord_id);
  v_name text := bot_clean_name(p_name);
begin
  if exists (
    select 1
    from tournament_entries e
    join tournaments t on t.id = e.tournament_id and t.status = 'running'
    join tournament_rounds r on r.tournament_id = t.id and r.started_at is not null
    where e.player_id = v_id
  ) then
    raise exception '大会が始まっているため、終わるまで名前を変えられません。'
      using errcode = 'check_violation';
  end if;

  update players
     set past_names = array_append(past_names, display_name), display_name = v_name
   where id = v_id and display_name <> v_name;
end;
$$;

-- エントリー。新しく入ったら true、既に入っていたら false。
create or replace function bot_enter_tournament(p_tournament_id uuid, p_discord_id text)
  returns boolean
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_id uuid := bot_player(p_discord_id);
  v_t  tournaments;
begin
  -- 締切の処理や同時のエントリーと順番に並ばせる（押さえてから状態を見る）
  select * into v_t from tournaments where id = p_tournament_id for update;
  if v_t.id is null then
    raise exception '大会が見つかりません。' using errcode = 'no_data_found';
  end if;
  if v_t.match_type = '2v2' then
    raise exception 'チーム戦のエントリーはDiscordではできません。' using errcode = 'check_violation';
  end if;
  if exists (select 1 from tournament_entries
             where tournament_id = p_tournament_id and player_id = v_id) then
    return false;
  end if;
  if v_t.status <> 'recruiting' or v_t.entry_deadline <= now() then
    raise exception 'この大会のエントリーは受け付けていません。' using errcode = 'check_violation';
  end if;
  -- ボットの大会は最大64人。これより小さい定員は entries_capacity_trigger が見る
  if (select count(*) from tournament_entries where tournament_id = p_tournament_id) >= 64 then
    raise exception 'この大会は定員（64）に達しています。' using errcode = 'check_violation';
  end if;

  insert into tournament_entries (tournament_id, player_id) values (p_tournament_id, v_id);
  return true;
end;
$$;

-- エントリーの取り消し。取り消したら true、もともと入っていなければ false。
-- 利用停止中の人も通す（自分で抜けられないと、運営が外して回ることになる）。
create or replace function bot_cancel_entry(p_tournament_id uuid, p_discord_id text)
  returns boolean
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_status text;
begin
  select status into v_status from tournaments where id = p_tournament_id for update;
  if v_status is distinct from 'recruiting' then
    raise exception '募集が締め切られているため取り消せません。' using errcode = 'check_violation';
  end if;

  delete from tournament_entries e using players p
    where e.tournament_id = p_tournament_id and e.player_id = p.id
      and p.discord_id = p_discord_id;
  return found;
end;
$$;

-- 締め切って対戦表を保存する。
--
-- 表の組み立てとシード決めはここではやらない。サイトと同じ js/bracket.js の
-- createBracket をボットでも使い、出来た表を p_bracket で受け取る（同じ処理を
-- SQLにも書くと、片方だけ直して食い違うため）。
-- ここが見るのは「表の顔ぶれが、いまのエントリーとちょうど同じか」。ボットが表を
-- 作っている間に出入りがあると食い違うので、その場合は 40001 を返す。
-- ボットは読み直して、表を作り直すこと。
create or replace function bot_start_tournament(
  p_tournament_id uuid, p_seeds uuid[], p_bracket jsonb
) returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_t       tournaments;
  v_entries uuid[];
  v_slots   uuid[];
begin
  select * into v_t from tournaments where id = p_tournament_id for update;
  if v_t.status is distinct from 'recruiting' then
    raise exception '募集中の大会ではありません。' using errcode = 'check_violation';
  end if;
  if v_t.match_type = '2v2' then
    raise exception 'チーム戦はボットでは開始できません。' using errcode = 'check_violation';
  end if;

  select array_agg(player_id order by player_id) into v_entries
    from tournament_entries where tournament_id = p_tournament_id;
  if coalesce(cardinality(v_entries), 0) < 2 then
    raise exception '参加者が2人以上必要です。' using errcode = 'check_violation';
  end if;

  select array_agg(s.id::uuid order by s.id::uuid) into v_slots
    from jsonb_array_elements(p_bracket->'rounds'->0->'matches') m,
         lateral (values (m->>'player1Id'), (m->>'player2Id')) s(id)
    where s.id is not null;
  if v_slots is distinct from v_entries
     or (select array_agg(x order by x) from unnest(p_seeds) x) is distinct from v_entries then
    raise exception '対戦表とエントリーの顔ぶれが合いません。作り直してください。'
      using errcode = 'serialization_failure';
  end if;

  update tournament_entries e set seed = s.ord
    from unnest(p_seeds) with ordinality s(id, ord)
    where e.tournament_id = p_tournament_id and e.player_id = s.id;
  insert into brackets (tournament_id, data) values (p_tournament_id, p_bracket)
    on conflict (tournament_id) do update set data = excluded.data;
  update tournaments set status = 'running' where id = p_tournament_id;
end;
$$;

-- 回戦の開始。始めたら true、既に始まっていたら false（二度押ししても時刻は動かない）。
-- p_streamed は配信台に乗せる試合。null なら、サイトで決めてあるものをそのまま使う。
create or replace function bot_start_round(
  p_tournament_id uuid, p_round_index int, p_discord_id text, p_streamed uuid[] default null
) returns boolean
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_me      uuid := bot_organizer(p_tournament_id, p_discord_id);
  v_matches jsonb;
begin
  select data->'rounds'->p_round_index->'matches' into v_matches
    from brackets where tournament_id = p_tournament_id for update;
  if v_matches is null or p_round_index < 0 then
    raise exception '回戦が見つかりません。' using errcode = 'no_data_found';
  end if;
  if (select status from tournaments where id = p_tournament_id) <> 'running' then
    raise exception '進行中の大会ではありません。' using errcode = 'check_violation';
  end if;
  if exists (select 1 from tournament_rounds where tournament_id = p_tournament_id
             and round_index = p_round_index and started_at is not null) then
    return false;
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_matches) m
    where not (m->>'confirmed')::boolean
      and (m->>'player1Id' is null or m->>'player2Id' is null)
  ) then
    raise exception '前の回戦が終わっていないため開始できません。' using errcode = 'check_violation';
  end if;
  if exists (
    select 1 from unnest(p_streamed) s
    where not exists (select 1 from jsonb_array_elements(v_matches) m where m->>'id' = s::text)
  ) then
    raise exception '配信台の試合がこの回戦にありません。' using errcode = 'check_violation';
  end if;

  insert into tournament_rounds (tournament_id, round_index, streamed_match_ids, started_at, started_by)
    values (p_tournament_id, p_round_index, coalesce(p_streamed, '{}'), now(), v_me)
    on conflict (tournament_id, round_index) do update
      set streamed_match_ids = coalesce(p_streamed, tournament_rounds.streamed_match_ids),
          started_at = excluded.started_at, started_by = excluded.started_by;
  return true;
end;
$$;

-- 結果を入れてよい試合かを確かめて返す。対戦表の行を押さえるので、同じ大会の
-- 結果の書き込みは順番に並ぶ（両者が同時に押しても二重に確定しない）。
create or replace function bot_open_match(p_tournament_id uuid, p_match_id uuid) returns jsonb
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_m jsonb;
begin
  perform 1 from brackets where tournament_id = p_tournament_id for update;
  v_m := bracket_match(p_tournament_id, p_match_id);
  if v_m is null then
    raise exception '対象の試合が見つかりません。' using errcode = 'no_data_found';
  end if;
  if exists (select 1 from tournaments where id = p_tournament_id
             and (status <> 'running' or match_type = '2v2')) then
    raise exception 'この大会の結果は入力できません。' using errcode = 'check_violation';
  end if;
  if (v_m->>'confirmed')::boolean then
    raise exception 'この試合は既に確定済みです。間違いがあれば運営に知らせてください。'
      using errcode = 'check_violation';
  end if;
  if v_m->>'player1Id' is null or v_m->>'player2Id' is null
     or not round_is_started(p_tournament_id, p_match_id) then
    raise exception 'この試合はまだ始まっていません。' using errcode = 'check_violation';
  end if;
  return v_m;
end;
$$;

-- 結果の書き込み（下の関数だけが使う）。p_score が null なら不戦勝。
create or replace function bot_save_result(
  p_tournament_id uuid, p_match jsonb, p_winner uuid, p_score text
) returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_match_id uuid := (p_match->>'id')::uuid;
  v_loser    uuid := (case when p_match->>'player1Id' = p_winner::text
                      then p_match->>'player2Id' else p_match->>'player1Id' end)::uuid;
  v_data     jsonb;
  v_path     text[];
begin
  select apply_match_result_json(data, v_match_id, p_winner, v_loser, p_score) into v_data
    from brackets where tournament_id = p_tournament_id;

  if p_score is null then
    -- apply_match_result_json は不戦勝の印を付けないので、ここで付ける
    select array['rounds', (r.ord - 1)::text, 'matches', (m.ord - 1)::text, 'isWalkover']
      into v_path
      from jsonb_array_elements(v_data->'rounds') with ordinality r(j, ord),
           jsonb_array_elements(r.j->'matches') with ordinality m(j, ord)
      where m.j->>'id' = v_match_id::text;
    v_data := jsonb_set(v_data, v_path, 'true');
  end if;

  update brackets set data = v_data where tournament_id = p_tournament_id;
  insert into matches (id, tournament_id, winner_id, loser_id, score, round)
    values (v_match_id, p_tournament_id, p_winner, v_loser, p_score, p_match->>'round');
end;
$$;

-- 勝者による結果の申告。押した人が勝者になる。相手の承認は要らない。
-- 受け取るのは負けた側が取ったゲーム数だけで、勝った側の数は best_of から決まる
-- （BO3なら 0 か 1 → 2-0 / 2-1）。
create or replace function bot_report_result(
  p_tournament_id uuid, p_match_id uuid, p_discord_id text, p_loser_games int
) returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_m    jsonb := bot_open_match(p_tournament_id, p_match_id);
  v_me   uuid;
  v_need int;
begin
  -- 停止中でも、始まった試合の結果は入れられる（相手まで先に進めなくなるため）
  select id into v_me from players where discord_id = p_discord_id;
  if v_me is null or v_me::text not in (v_m->>'player1Id', v_m->>'player2Id') then
    raise exception 'この対戦の当事者ではありません。' using errcode = 'insufficient_privilege';
  end if;

  -- 決勝だけ final_best_of。三位決定戦は決勝と同じ回戦にあるが best_of を使う
  select (case when bracket_round_index(p_tournament_id, p_match_id)
                    = jsonb_array_length(b.data->'rounds') - 1
                and not coalesce((v_m->>'isThirdPlace')::boolean, false)
               then t.final_best_of else t.best_of end + 1) / 2
    into v_need
    from tournaments t join brackets b on b.tournament_id = t.id
    where t.id = p_tournament_id;
  if p_loser_games is null or p_loser_games < 0 or p_loser_games >= v_need then
    raise exception 'ゲームカウントが正しくありません。' using errcode = 'check_violation';
  end if;

  -- スコアの左が player1 側
  perform bot_save_result(p_tournament_id, v_m, v_me,
    case when v_me::text = v_m->>'player1Id'
         then v_need || '-' || p_loser_games else p_loser_games || '-' || v_need end);

  -- 試合が行われたので、返事待ちの不戦勝の申請は取り下げる
  update walkover_requests set resolved_at = now(), approved = false
    where tournament_id = p_tournament_id and match_id = p_match_id and resolved_at is null;
end;
$$;

-- 不戦勝の申請。回戦の開始から10分たつまでは出せない。戻り値は申請のID。
create or replace function bot_request_walkover(
  p_tournament_id uuid, p_match_id uuid, p_discord_id text
) returns uuid
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_m  jsonb := bot_open_match(p_tournament_id, p_match_id);
  v_me uuid := bot_player(p_discord_id);
  v_id uuid;
begin
  if v_me::text not in (v_m->>'player1Id', v_m->>'player2Id') then
    raise exception 'この対戦の当事者ではありません。' using errcode = 'insufficient_privilege';
  end if;
  if exists (
    select 1 from tournament_rounds where tournament_id = p_tournament_id
      and round_index = bracket_round_index(p_tournament_id, p_match_id)
      and started_at > now() - interval '10 minutes'
  ) then
    raise exception '不戦勝の申請は、開始の案内から10分たってからできます。'
      using errcode = 'check_violation';
  end if;

  insert into walkover_requests (tournament_id, match_id, requester_id)
    values (p_tournament_id, p_match_id, v_me)
    on conflict (tournament_id, match_id) where resolved_at is null do nothing
    returning id into v_id;
  if v_id is null then
    raise exception 'この試合の申請は、もう運営に届いています。' using errcode = 'unique_violation';
  end if;
  return v_id;
end;
$$;

-- 不戦勝の申請への運営の返事。認めると、申請した人の勝ちで確定する。
create or replace function bot_resolve_walkover(
  p_request_id uuid, p_discord_id text, p_approve boolean
) returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_r  walkover_requests;
  v_me uuid;
  v_m  jsonb;
begin
  select * into v_r from walkover_requests where id = p_request_id;
  if v_r.id is null then
    raise exception '申請が見つかりません。' using errcode = 'no_data_found';
  end if;
  v_me := bot_organizer(v_r.tournament_id, p_discord_id);

  -- 対戦表を先に押さえる（結果の申告と同じ順番にして、互いに待ち合うのを防ぐ）
  perform 1 from brackets where tournament_id = v_r.tournament_id for update;
  update walkover_requests set resolved_at = now(), resolved_by = v_me, approved = p_approve
    where id = p_request_id and resolved_at is null;
  if not found then
    raise exception 'この申請は対応済みです。' using errcode = 'check_violation';
  end if;

  if p_approve then
    v_m := bot_open_match(v_r.tournament_id, v_r.match_id);
    -- 申請のあとに運営が組み合わせを直していると、別の人の試合になっていることがある
    if v_r.requester_id::text not in (v_m->>'player1Id', v_m->>'player2Id') then
      raise exception '申請した人は、もうこの対戦の当事者ではありません。'
        using errcode = 'check_violation';
    end if;
    perform bot_save_result(v_r.tournament_id, v_m, v_r.requester_id, null);
  end if;
end;
$$;

-- まだ送っていない催促の一覧。開始の案内から20分で選手、30分で運営。
-- 送る直前に bot_claim_notice(tournament_id, kind, match_id, started_at) を呼び、
-- true が返ったものだけを送る。
create or replace function bot_due_reminders()
  returns table (
    tournament_id uuid, channel_id text, match_id uuid, kind text, started_at timestamptz,
    player1_id uuid, player2_id uuid, walkover_pending boolean
  )
  language sql
  security definer
  stable
  set search_path = public
as $$
  select t.id, d.channel_id, (m->>'id')::uuid, k.kind, r.started_at,
         (m->>'player1Id')::uuid, (m->>'player2Id')::uuid,
         exists (select 1 from walkover_requests w
                 where w.tournament_id = t.id and w.match_id::text = m->>'id'
                   and w.resolved_at is null)
  from tournaments t
  join discord_tournaments d on d.tournament_id = t.id and d.channel_deleted_at is null
  join tournament_rounds r on r.tournament_id = t.id
  join brackets b on b.tournament_id = t.id
  cross join lateral jsonb_array_elements(b.data->'rounds'->r.round_index->'matches') m
  join (values ('remind_players', interval '20 minutes'),
               ('remind_organizers', interval '30 minutes')) k(kind, wait)
    on r.started_at <= now() - k.wait
  where t.status = 'running'
    and not (m->>'confirmed')::boolean
    and not exists (
      select 1 from bot_notices n
      where n.tournament_id = t.id and n.kind = k.kind
        and n.target = m->>'id' and n.base_at = r.started_at
    );
$$;

-- 通知を送る権利を取る。true なら送ってよい。false なら、もう誰かが送っている。
-- 送信に失敗したときは、bot_notices のその行を消せば次の回でやり直せる。
create or replace function bot_claim_notice(
  p_tournament_id uuid, p_kind text, p_target text default '',
  p_base_at timestamptz default '-infinity'
) returns boolean
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  insert into bot_notices (tournament_id, kind, target, base_at)
    values (p_tournament_id, p_kind, p_target, p_base_at)
    on conflict do nothing;
  return found;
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
select
  (select count(*) = 16 from pg_proc
    where pronamespace = 'public'::regnamespace and proname like 'bot\_%')  as "関数がそろっている",
  (select bool_and(has_function_privilege('service_role', oid, 'EXECUTE')) from pg_proc
    where pronamespace = 'public'::regnamespace and proname like 'bot\_%')  as "ボットは使える",
  (select not bool_or(has_function_privilege('anon', oid, 'EXECUTE')
                      or has_function_privilege('authenticated', oid, 'EXECUTE')) from pg_proc
    where pronamespace = 'public'::regnamespace and proname like 'bot\_%')  as "利用者は使えない",
  (select not bool_or(has_table_privilege(r, t, 'SELECT,INSERT,UPDATE,DELETE'))
    from unnest(array['anon', 'authenticated']) r,
         unnest(array['discord_tournaments', 'bot_notices', 'walkover_requests']) t)
                                                                            as "利用者は表を読めない";
