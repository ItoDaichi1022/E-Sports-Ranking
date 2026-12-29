-- ============================================================================
-- リセット用 1: 件数を数える（何も消さない。何度実行してもよい）
--
-- 消す前と消した後の、両方で使う。
--   消す前 … 「件数」の列が、これから消える数
--   消した後 … 全部の行が「OK 0件」になっていれば完了
-- ============================================================================

select t.name as "対象", t.n as "件数",
       case when t.n = 0 then 'OK 0件' else 'データあり' end as "状態"
from (
  select 1 as ord, '大会 (tournaments)' as name, count(*) as n from public.tournaments
  union all select 2,  '大会の運営 (tournament_organizers)',   count(*) from public.tournament_organizers
  union all select 3,  'チーム (tournament_teams)',            count(*) from public.tournament_teams
  union all select 4,  'エントリー (tournament_entries)',      count(*) from public.tournament_entries
  union all select 5,  'トーナメント表 (brackets)',            count(*) from public.brackets
  union all select 6,  '回戦の開始と配信台 (tournament_rounds)', count(*) from public.tournament_rounds
  union all select 7,  '試合結果 (matches)',                   count(*) from public.matches
  union all select 8,  '対戦チャット (match_chat_messages)',   count(*) from public.match_chat_messages
  union all select 9,  'ルームコード (match_room_codes)',      count(*) from public.match_room_codes
  union all select 10, '運営への報告 (match_chat_reports)',    count(*) from public.match_chat_reports
  union all select 11, '選手への通報 (player_reports)',        count(*) from public.player_reports
  union all select 12, '大会への通報 (tournament_reports)',    count(*) from public.tournament_reports
  union all select 13, 'ランキング (published_rankings)',      count(*) from public.published_rankings
  union all select 14, 'お知らせの記事 (announcements)',       count(*) from public.announcements
  union all select 15, '選手 (players)',                       count(*) from public.players
  union all select 16, 'アカウント (auth.users)',              count(*) from auth.users
  union all select 17, '画像: アイコン (avatars)',             count(*) from storage.objects where bucket_id = 'avatars'
  union all select 18, '画像: 大会・お知らせ (images)',        count(*) from storage.objects where bucket_id = 'images'
) t
order by t.ord;
