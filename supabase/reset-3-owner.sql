-- ============================================================================
-- リセット用 3: 自分だけをサイトの持ち主（owner）にする
--
-- 先にサイトでDiscordログインと選手登録を済ませておくこと。
--
-- 下の「ここにDiscord ID」を自分のDiscord ID（数字だけ）に書き換えて Run を押す。
-- IDが分からないときは、Table Editor の players を開いて、自分の行の
-- discord_id を見る。
--
-- 当てはまる選手がいなければ、何も変えずに止まる。
-- ほかに owner がいた場合は、一般の選手（player）に戻す。
-- ============================================================================

do $$
declare
  v_discord_id text := 'ここにDiscord ID';   -- ← 書き換える
begin
  if not exists (select 1 from public.players
                 where discord_id = v_discord_id and user_id is not null) then
    raise exception 'このDiscord IDでログイン・登録した選手が見つかりません。何も変えていません。';
  end if;

  update public.players set role = 'player' where role = 'owner' and discord_id is distinct from v_discord_id;
  update public.players set role = 'owner'  where discord_id = v_discord_id;
end $$;

-- 確認。自分の1行だけが出れば成功。
select display_name as "名前", discord_id as "Discord ID", role as "権限"
from public.players
where role <> 'player';
