-- 大会をランキングから外す・戻す操作を、サイトの持ち主だけができるようにする。
--
-- 大会は終わればすべてランキングに入るようになった。いたずらの大会を外すための、
-- 持ち主専用の入り口をここで作る（使う列は、前からある tournaments.ranking_opt_in）。
-- いまあるデータは変わらない。何度実行しても同じ結果になる。

begin;

create or replace function set_tournament_ranked(p_tournament_id uuid, p_ranked boolean) returns void
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  if not coalesce(is_owner(), false) then
    raise exception 'ランキングの設定を変えられるのは、サイトの持ち主だけです。' using errcode = '42501';
  end if;
  update tournaments set ranking_opt_in = coalesce(p_ranked, true) where id = p_tournament_id;
  if not found then
    raise exception '大会が見つかりません。' using errcode = 'no_data_found';
  end if;
end;
$$;

revoke all on function set_tournament_ranked(uuid, boolean) from public, anon;
grant execute on function set_tournament_ranked(uuid, boolean) to authenticated;

commit;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- 確認（この結果が画面に出る）。2つとも true なら成功。
-- ---------------------------------------------------------------------------
select
  has_function_privilege('authenticated', 'set_tournament_ranked(uuid, boolean)', 'EXECUTE') as "ログインした人は呼べる",
  not has_function_privilege('anon', 'set_tournament_ranked(uuid, boolean)', 'EXECUTE') as "ログインしていない人は呼べない";
