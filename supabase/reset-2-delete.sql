-- ============================================================================
-- リセット用 2: 中身をすべて消す
--
-- 【元に戻せない】実行すると、大会・試合結果・選手・アカウント・お知らせの記事・
-- ランキング・通報・チャットがすべて消える。テーブルと機能は残る。
--
-- 間違って実行しても何も起きないよう、そのままでは止まる作りにしてある。
-- 消すときだけ、下の「まだ消さない」を「全部消す」に書き換えてから Run を押す。
--
-- 途中で失敗したら、全部が実行前の状態に戻る（一部だけ消えることはない）。
-- アップロード画像はここでは消えない。Storage の画面から消す。
-- ============================================================================

do $$
declare
  v_confirm text := 'まだ消さない';   -- ← 消すときは 全部消す に書き換える
begin
  if v_confirm <> '全部消す' then
    raise exception '安全のため止めました。何も消えていません。消すときは「まだ消さない」を「全部消す」に書き換えてください。';
  end if;

  -- 大会にぶら下がるものから順に消す。試合結果は選手を参照していて、
  -- 残っていると選手を消せない（on delete restrict）ので、必ず選手より先。
  delete from public.match_chat_reports;
  delete from public.match_chat_messages;
  delete from public.match_room_codes;
  delete from public.tournament_reports;
  delete from public.player_reports;
  delete from public.matches;
  delete from public.brackets;
  delete from public.tournament_rounds;
  delete from public.tournament_entries;
  delete from public.tournament_teams;
  delete from public.tournament_organizers;
  delete from public.tournaments;

  delete from public.published_rankings;
  delete from public.announcements;

  -- 最後に選手とアカウント。ログインの記録（auth.identities など）は一緒に消える。
  delete from public.players;
  delete from auth.users;
end $$;
