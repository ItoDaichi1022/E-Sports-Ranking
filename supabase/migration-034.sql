-- 選手名のふりがなを持てるようにする。動画の読み上げで、名前を読み間違えないため。
--
-- 【サイトとボットの新しい版を公開する前に実行すること】新しい版はこの欄を読むので、
-- 先に公開すると、ログインと選手登録が止まる。いまの版は、実行したあともそのまま動く。
-- いまある選手のデータは変わらない（ふりがなは空のまま）。何度実行しても同じ結果になる。

begin;

alter table players add column if not exists reading text;
alter table players drop constraint if exists players_reading_kana;
alter table players add constraint players_reading_kana
  check (reading ~ '^[ぁ-ゖァ-ー ]*[ぁ-ゖァ-ヺ][ぁ-ゖァ-ー ]*$' and char_length(reading) <= 64);

grant select (reading) on players to anon, authenticated;
grant insert (reading), update (reading) on players to authenticated;

-- 受け取る項目が増えるので、前の形は消してから作る（残すと、どちらを呼ぶのか決まらなくなる）
drop function if exists bot_register_player(text, text);
drop function if exists bot_rename_player(text, text);

-- ふりがなを整える。半角カナは全角に直し、かな以外（漢字・英字・数字など）は断る。
-- 使える字は players_reading_kana と、サイトの js/profile.js の readingOf にそろえること。
create or replace function bot_clean_reading(p_reading text) returns text
  language plpgsql
  immutable
  set search_path = public
as $$
declare
  v_reading text := btrim(regexp_replace(normalize(coalesce(p_reading, ''), NFKC), '\s+', ' ', 'g'));
begin
  if v_reading !~ '^[ぁ-ゖァ-ー ]*[ぁ-ゖァ-ヺ][ぁ-ゖァ-ー ]*$' or char_length(v_reading) > 64 then
    raise exception 'ふりがなは、ひらがなかカタカナだけで入力してください（例: Gyu → ぎゅう）。もう一度ボタンを押すと、入れ直せます。'
      using errcode = 'check_violation';
  end if;
  return v_reading;
end;
$$;

-- Discord内での新規登録。既に登録済みならその選手をそのまま返す（名前は変えない）。
-- p_reading を渡すと、登録済みの選手でもふりがなを書き込む（ふりがなの欄ができる前に
-- 登録した選手に、エントリーのときに聞くため）。
create or replace function bot_register_player(
  p_discord_id text, p_name text, p_reading text default null
) returns uuid
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_reading text := case when p_reading is not null then bot_clean_reading(p_reading) end;
  v_id      uuid;
begin
  if not exists (select 1 from players where discord_id = p_discord_id) then
    insert into players (discord_id, display_name)
      values (p_discord_id, bot_clean_name(p_name))
      on conflict (discord_id) do nothing;
  end if;
  v_id := bot_player(p_discord_id);
  if v_reading is not null then
    update players set reading = v_reading where id = v_id;
  end if;
  return v_id;
end;
$$;

-- 名前とふりがなの変更。出ている大会の1回戦が始まってから、その大会が終わるまでは
-- 名前を変えられない（ふりがなだけなら直せる）。
create or replace function bot_rename_player(
  p_discord_id text, p_name text, p_reading text default null
) returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_id      uuid := bot_player(p_discord_id);
  v_name    text := bot_clean_name(p_name);
  v_reading text := case when p_reading is not null then bot_clean_reading(p_reading) end;
begin
  if exists (select 1 from players where id = v_id and display_name <> v_name) and exists (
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
  if v_reading is not null then
    update players set reading = v_reading where id = v_id;
  end if;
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

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- 確認（この結果が画面に出る）。4つとも true なら成功。
-- ---------------------------------------------------------------------------
select
  has_column_privilege('anon', 'players', 'reading', 'SELECT') as "ふりがなの欄ができた",
  has_column_privilege('authenticated', 'players', 'reading', 'UPDATE') as "本人が直せる",
  bot_clean_reading('ｷﾞｭｳ') = 'ギュウ' as "ふりがなを整えられる",
  has_function_privilege('service_role', 'bot_register_player(text, text, text)', 'EXECUTE')
    and not has_function_privilege('anon', 'bot_register_player(text, text, text)', 'EXECUTE') as "登録できるのはボットだけ";
