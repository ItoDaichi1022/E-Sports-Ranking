-- ============================================================================
-- 差分適用スクリプト 031（028〜030 を実行し、操作画面を外したサイトを公開してから）
--
-- 既に schema.sql（＋002〜030）を実行済みのプロジェクトに、あとから入った
-- 変更だけを当てる。Supabaseダッシュボードの SQL Editor に貼り付けて「Run」。
-- 何度実行しても同じ結果になる。
--
-- 新しくプロジェクトを作る場合はこれは不要（schema.sql に取り込み済み）。
--
-- 内容（サイトから使わなくなった書き込みの許可を閉じる。データは1件も消さない）:
--   1. 大会・エントリー・対戦表・試合結果などへ、利用者が直接書き込む許可
--   2. 対戦チャット・ルームコード・運営への報告へ書き込む許可（過去の分は読める）
--   3. エントリーと結果入力の、サイト用の関数
--   4. 大会の削除と画像のアップロードを、サイト運営だけにする
--
-- ボットは別の権限（service_role）で動くので、影響を受けない。
-- ============================================================================

begin;

revoke insert, update, delete
  on tournament_teams, tournament_entries, brackets, matches, tournament_rounds,
     tournament_organizers, match_chat_messages, match_chat_reports, match_room_codes
  from anon, authenticated;

-- 大会の行は、削除だけ残す（下のポリシーでサイト運営に絞る）
revoke insert, update on tournaments from anon, authenticated;

-- 関数そのものは残し、利用者から呼べなくするだけにする
revoke all on function enter_tournament_as_team(uuid, text, uuid[])      from public, anon, authenticated;
revoke all on function cancel_team_entry(uuid)                           from public, anon, authenticated;
revoke all on function report_match_result(uuid, uuid, text, uuid)       from public, anon, authenticated;
revoke all on function my_entrant_id(uuid)                               from public, anon, authenticated;

drop policy if exists tournaments_delete on tournaments;
create policy tournaments_delete on tournaments
  for delete to authenticated
  using (is_admin());

drop policy if exists images_admin_insert on storage.objects;
create policy images_admin_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'images' and is_admin());

commit;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- 確認（この結果が画面に出る）。5つとも true なら成功。
-- ---------------------------------------------------------------------------
with closed as (
  select r.role, t.name
  from unnest(array['anon', 'authenticated']) r(role),
       unnest(array['tournament_teams', 'tournament_entries', 'brackets', 'matches',
                    'tournament_rounds', 'tournament_organizers', 'match_chat_messages',
                    'match_chat_reports', 'match_room_codes']) t(name)
), f as (
  select oid from pg_proc
  where pronamespace = 'public'::regnamespace
    and proname = any(array['enter_tournament_as_team', 'cancel_team_entry',
                            'report_match_result', 'my_entrant_id'])
)
select
  (select not bool_or(has_table_privilege(role, name, 'INSERT,UPDATE,DELETE')
                      or has_any_column_privilege(role, name, 'INSERT,UPDATE')) from closed)
    and not has_any_column_privilege('authenticated', 'tournaments', 'INSERT,UPDATE')
                                                             as "利用者は大会を書き換えられない",
  (select not bool_or(has_function_privilege('anon', oid, 'EXECUTE')
                      or has_function_privilege('authenticated', oid, 'EXECUTE')) from f)
                                                             as "古い関数は使えない",
  has_table_privilege('anon', 'tournaments', 'SELECT')
    and has_table_privilege('anon', 'brackets', 'SELECT')
    and has_table_privilege('anon', 'matches', 'SELECT')     as "見るのは今までどおり",
  has_table_privilege('service_role', 'tournaments', 'INSERT')
    and has_function_privilege('service_role', 'bot_enter_tournament(uuid, text)', 'EXECUTE')
                                                             as "ボットは使える",
  (select count(*) = 2 from pg_policies
   where policyname in ('tournaments_delete', 'images_admin_insert')
     and coalesce(qual, with_check) like '%is_admin()%')     as "大会の削除と画像はサイト運営だけ";
