-- ============================================================================
-- トーナメント運営＆ランキングサイト データベーススキーマ
--
-- Supabaseダッシュボードの SQL Editor に貼り付けて実行する。
-- 何度実行しても同じ結果になるよう、可能な範囲で冪等に書いている。
--
-- 設計の要点:
--   * 選手 = ユーザーアカウント。players.user_id が auth.users を指す。
--     user_id が null の行は運営が代理登録した選手（移行してきた既存26人）。
--   * 閲覧は認証不要（anonロールにSELECTを与える）。書き込みだけRLSで絞る。
--   * ブラケットは既存のJS実装が扱うオブジェクト構造をそのままJSONBで保持し、
--     js/bracket.js / js/bracketView.js を書き換えずに済ませる。
-- ============================================================================

-- ---------------------------------------------------------------------------
-- テーブル
-- ---------------------------------------------------------------------------

create table if not exists players (
  id              uuid primary key default gen_random_uuid(),
  -- 本人のアカウント。null = 運営が代理登録した選手（本人がまだ紐付いていない）
  user_id         uuid unique references auth.users(id) on delete set null,
  -- DiscordのユーザーID。桁が大きいので文字列で持つ。null = まだ分からない選手。
  --
  -- 【非公開】select のGRANTに入れていない（下の「権限（列単位）」節）。
  -- 【利用者には書かせない】決まるのは、Discordログインで確認できた値
  -- （players_fill_discord_id）か、ボット（service_role）の書き込みだけ。
  discord_id      text constraint players_discord_id_key unique,
  display_name    text not null,
  -- 名前のふりがな。動画の読み上げに使う。null = まだ聞いていない選手
  reading         text,
  -- 名前を変更したときの旧名。戦績はidに紐づくので名前が変わっても分断されない
  past_names      text[] not null default '{}',
  -- プロフィール表示用。本人が自由に記入・変更できる（主キーではない）
  game_account_id text,
  bio             text,
  -- アイコン画像。Storageの avatars バケットに置いた公開URLを入れる
  avatar_url      text,
  main_characters text[] not null default '{}',
  sns_x           text,
  sns_twitch      text,
  sns_youtube     text,
  role            text not null default 'player',
  created_at      timestamptz not null default now(),
  -- 利用停止（BAN）にした時刻と、停止した運営。null なら停止されていない。
  --
  -- 【この2列を update のGRANTに足してはいけない】players の UPDATE は列単位で
  -- 絞ってある（下の「権限（列単位）」節）。足すと停止された本人が自分で解除できる。
  -- 書き換えは admin_set_player_ban（security definer）からだけ行う。
  --
  -- 停止の理由は列に持たない。players の SELECT は誰にでも開いている（閉じると
  -- 一覧も対戦表も読めなくなる）ので、ここに書いた運営のメモは全員に読まれる。
  -- 理由にあたるものは player_reports に残る。
  banned_at       timestamptz,
  banned_by       uuid references players(id) on delete set null,
  -- 検索用。名前・ゲームID・過去名（直近2件）を1本の小文字の文字列にまとめる。
  --
  -- 画面の検索欄（選手検索・参加者選び・相方選び・運営の指名）はここを ilike で
  -- 引く。ブラウザへ全選手を配らずに済ませるための列で、js/db.js の searchPlayers が
  -- 唯一の利用者。生成列なので書き込みは要らず、元の列を変えれば必ず追随する。
  --
  -- 【array_to_string でまとめないこと】あれは IMMUTABLE ではないため、生成列の式に
  -- 書くと弾かれる。添字（array_length と subscript）は IMMUTABLE なので通る。
  --
  -- 【直近2件だけなのは画面に合わせるため】選手ページに出す過去名も直近2件。
  -- 全履歴を対象にすると、画面のどこにも出ていない名前で見つかることになる。
  search_text     text generated always as (
    lower(display_name)
    || ' ' || lower(coalesce(game_account_id, ''))
    || ' ' || lower(coalesce(past_names[array_length(past_names, 1)], ''))
    || ' ' || lower(coalesce(past_names[array_length(past_names, 1) - 1], ''))
  ) stored,
  -- owner はサイトの持ち主で1人だけ（ランキングの公開を握る）。
  -- admin はサイト全体の運営で、すべての大会を触れる。
  -- player は一般の選手だが、大会は誰でも作れる（作った大会の運営になる）。
  constraint players_role_check check (role in ('player', 'admin', 'owner')),
  constraint players_display_name_not_blank check (btrim(display_name) <> ''),
  constraint players_reading_kana check (reading ~ '^[ぁ-ゖァ-ー ]*[ぁ-ゖァ-ヺ][ぁ-ゖァ-ー ]*$' and char_length(reading) <= 64),
  constraint players_discord_id_format check (discord_id ~ '^[0-9]{15,20}$')
);

create table if not exists tournaments (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  -- 開催日時。開始時刻まで持つ（migration-026 で date から変えた）。列の名前は
  -- 参照している場所が多いので date のままにしてある ── 画面に出す言葉のほうを
  -- 「開催日時」にそろえた。時刻を持たなかった頃の大会は日本時間の0:00になっている。
  date       timestamptz,
  format     text not null default 'single_elim',
  -- 対戦方法。'1v1' / 'relay' はランキング反映の対象、'2v2' / 'other' は対象外
  -- （条件は js/rankingEligibility.js）。null はこの列より前に作られた大会で、対象外扱い。
  match_type      text,
  -- match_type = 'other' のときだけ意味を持つ、運営が書いた対戦方法の説明
  match_type_note text,
  -- ランキングに反映させるかどうかの、運営の意思。偽なら条件（人数・対戦方法・配信元）を
  -- 満たしていてもスコアに入れない ── エキシビションや練習会のための逃げ道。
  -- 既定は真なので、この列より前に作られた大会はこれまでどおり条件だけで決まる。
  ranking_opt_in  boolean not null default true,
  rules      text,
  -- 大会のバナー画像。Storageの images バケットに置いた公開URL
  image_url  text,
  -- 配信元。この大会の配信を見に行くURL。
  -- ランキング反映の条件でもあり、ホストがYouTube（youtube.com / youtu.be）の大会だけが
  -- スコア計算の対象になる（判定は js/rankingEligibility.js）。空欄・他サイトのURLでも
  -- 大会は開ける（その場合は対象外）。
  stream_url text,
  -- 三位決定戦を行うか。真ならブラケット生成時に準決勝の敗者どうしの試合を足す
  -- （js/bracket.js）。行わない大会では準決勝で負けた2人は同率のベスト4になる。
  third_place_match boolean not null default false,
  -- 何ゲームの試合か（3 = 2本先取）。final_best_of は決勝だけに使い、三位決定戦は
  -- best_of のほう。いま見ているのはボットの結果申告（bot_report_result）だけで、
  -- サイトからの入力はこれに縛られない。
  best_of       int not null default 3,
  final_best_of int not null default 5,
  -- draft(準備中) → recruiting(募集中) → running(進行中) → finished(終了)
  status     text not null default 'draft',
  capacity   int,
  -- 運営が掲げるエントリーの締切時刻（任意）。「いつまでに入ればよいか」を選手に
  -- 見せるためだけの列で、この時刻を過ぎても何も自動では起きない ── 締め切って
  -- ブラケットを作るのは今までどおり運営の操作（js/entries.js の
  -- closeRecruitmentAndStart）で、時刻はその判断材料として出す。
  -- date 列と違って時刻に意味があるので timestamptz で持つ。
  entry_deadline timestamptz,
  -- 大会規模の重み。null なら参加人数から自動算出（js/ranking.js）
  weight     numeric,
  created_by uuid references players(id) on delete set null,
  created_at timestamptz not null default now(),
  -- 終了した時刻。終了でない間は null（touch_tournament_finished_at が入れる）
  finished_at timestamptz,
  constraint tournaments_status_check check (status in ('draft', 'recruiting', 'running', 'finished')),
  constraint tournaments_format_check check (format in ('single_elim', 'double_elim', 'round_robin')),
  constraint tournaments_match_type_check check (match_type is null or match_type in ('1v1', 'relay', '2v2', 'other')),
  constraint tournaments_capacity_check check (capacity is null or capacity >= 2),
  constraint tournaments_best_of_check check (best_of in (1, 3, 5, 7, 9) and final_best_of in (1, 3, 5, 7, 9)),
  constraint tournaments_name_not_blank check (btrim(name) <> '')
);

-- この大会を管理できる選手。
--
-- 大会は誰でも作れる（サイト全体の運営権限は要らない）。その代わり、触れるのは
-- 自分が運営に入っている大会だけになる。作った人は下のトリガで自動的に入る。
-- 誰が運営かは隠すものではないので、閲覧は全員に開けて大会ページに出す。
create table if not exists tournament_organizers (
  tournament_id uuid not null references tournaments(id) on delete cascade,
  player_id     uuid not null references players(id) on delete cascade,
  created_at    timestamptz not null default now(),
  primary key (tournament_id, player_id)
);

-- 2v2（チーム戦）の大会でブラケットの枠に入る単位。
--
-- 個人戦では「出場枠＝選手」だが、チーム戦では「出場枠＝チーム」になる。
-- チームIDもuuidなので、brackets のJSON構造（player1Id / player2Id）は変えなくてよい。
-- 入っているIDが選手かチームかは、大会の match_type で決まる。
create table if not exists tournament_teams (
  id            uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references tournaments(id) on delete cascade,
  name          text not null,
  -- 募集締切後に確定するシード順（1 = 第1シード）。tournament_entries.seed の
  -- チーム版で、チーム大会ではこちらだけを使う
  seed          int,
  -- 確定した成績（勝ち上がりの深さ。優勝=1）。メンバーの entries 行にも同じ値を
  -- 書き写すので、選手ページはチームの存在を知らなくても成績を出せる
  placement     int,
  created_at    timestamptz not null default now(),
  constraint teams_name_not_blank check (btrim(name) <> ''),
  -- 対戦表でどちらのチームか分からなくなるため、同じ大会に同名は作らせない
  constraint teams_name_unique unique (tournament_id, name)
);

-- 大会へのエントリー（募集ページの「エントリー」ボタン）
create table if not exists tournament_entries (
  tournament_id uuid not null references tournaments(id) on delete cascade,
  player_id     uuid not null references players(id) on delete cascade,
  -- チーム戦のとき、この選手が属するチーム。個人戦では null。
  -- 同じチームの2人が同じ team_id を共有する。主キー (tournament_id, player_id) が
  -- 「1人が同じ大会で2チームに入る」を自動的に防ぐ。
  team_id       uuid references tournament_teams(id) on delete cascade,
  -- 募集締切後に確定するシード順（1 = 第1シード）。締切前は null。
  -- チーム大会では tournament_teams.seed を使うのでこちらは null のまま
  seed          int,
  -- 確定した成績を「勝ち上がりの深さ」で持つ。優勝=1、準優勝=2、ベスト4=4 …
  -- 小さいほど上位。null は未確定（進行中、または結果を確定していない大会）。
  --
  -- ブラケットのJSONから毎回計算することもできるが、それだと選手ページを開くだけで
  -- 全大会の対戦表を読む必要があり、通信量の大半をブラケットが占めてしまう。
  placement     int,
  entered_at    timestamptz not null default now(),
  primary key (tournament_id, player_id)
);

create table if not exists brackets (
  tournament_id uuid primary key references tournaments(id) on delete cascade,
  data          jsonb not null,
  updated_at    timestamptz not null default now()
);

-- 回戦ごとの開始と配信台。
--
-- 選手がゲームカウントを入力できるのは、運営がその回戦を開始してから。
-- 配信台（＝配信に乗せる試合）は任意で、未定のままでも回戦は開始できる
-- （配信を伴わない大会や、その回戦だけ配信しない大会があるため）。
-- 基本は1回戦につき1試合だが、全試合を配信する大会もあるので複数選べる。
create table if not exists tournament_rounds (
  tournament_id      uuid not null references tournaments(id) on delete cascade,
  -- ブラケットの rounds 配列の位置（0始まり）。ラウンド名（R1/QF/SF/F）は
  -- 表の大きさで変わるので、位置で持つほうが崩れない
  round_index        int not null,
  streamed_match_ids uuid[] not null default '{}',
  -- 開始通知を出した時刻。null なら未開始（選手は報告できない）
  started_at         timestamptz,
  started_by         uuid references players(id) on delete set null,
  primary key (tournament_id, round_index)
);

-- 確定した試合。個人戦は winner_id / loser_id、チーム戦は winner_team_id /
-- loser_team_id が入り、制約でどちらか一方だけを許す。
--
-- 別テーブルに分けると「1大会の試合は matches を見れば分かる」性質が崩れ、
-- js/db.js の syncTournamentProgress の照合が二重になるので、同じテーブルに置く。
--
-- チーム戦の行は winner_id が null になるため、js/playerStats.js の
-- 「自分が勝者か敗者か」の絞り込みに引っかからない。これで2v2の勝敗は個人の
-- 通算成績（W-L）に混ざらない（個人ランキングが2v2を除外しているのと揃える）。
create table if not exists matches (
  id             uuid primary key default gen_random_uuid(),
  tournament_id  uuid not null references tournaments(id) on delete cascade,
  winner_id      uuid references players(id) on delete restrict,
  loser_id       uuid references players(id) on delete restrict,
  winner_team_id uuid references tournament_teams(id) on delete cascade,
  loser_team_id  uuid references tournament_teams(id) on delete cascade,
  score          text,
  round          text not null,
  -- 列がnullのとき check は NULL（＝通過）になるので、使っていない側の組は素通りする。
  -- ここを `is distinct from` にすると null 同士がfalseと評価され、全行が弾かれる。
  constraint matches_distinct_players check (winner_id <> loser_id),
  constraint matches_distinct_teams check (winner_team_id <> loser_team_id),
  constraint matches_entrant_check check (
    (winner_id is not null and loser_id is not null
     and winner_team_id is null and loser_team_id is null)
    or
    (winner_team_id is not null and loser_team_id is not null
     and winner_id is null and loser_id is null)
  )
);

-- 対戦カードごとのチャット。部屋はブラケットの試合1つにつき1つで、読み書きできるのは
-- その試合の当事者と運営だけ（閲覧が全員に開いている他のテーブルとはここが違う）。
-- 同じ相手でもラウンドが違えば別の部屋になる。
--
-- 誰がどの部屋に入れるかは、参加者をここへコピーせず、そのつどブラケットのJSONを
-- 読んで判定する（下の can_use_match_chat）。コピーを持つと、参加者の入れ替えや
-- 連鎖的な結果の取り消しでブラケットだけが変わり、2つの情報がずれるため。
create table if not exists match_chat_messages (
  id            uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references tournaments(id) on delete cascade,
  -- ブラケットのJSON内の試合ID。matches テーブルには確定した試合しか無いので
  -- 外部キーは張れない（チャットは試合前から使うため、こちらが先に存在する）
  match_id      uuid not null,
  player_id     uuid not null references players(id) on delete cascade,
  body          text not null,
  created_at    timestamptz not null default now(),
  constraint chat_body_not_blank check (btrim(body) <> ''),
  constraint chat_body_length check (char_length(body) <= 500)
);

-- （ゲームカウントの承認待ちを置くテーブルは廃止した。当事者のどちらが入力しても
--  その場で確定する ── 経緯は下の report_match_result のコメント、
--  適用手順は supabase/migration-018.sql）

-- 対戦カードごとのルームコード。
--
-- チャットの発言として伝えると会話に埋もれてしまうので、専用の欄を1つ持たせて
-- 対戦チャットの上部と対戦表のカードに常に見えるようにする。
-- 記入できるのはその試合の当事者と運営。運営が回戦の開始前に配信台のコードを
-- 入れておけば、選手は開始と同時にコードを確認できる。
create table if not exists match_room_codes (
  tournament_id uuid not null references tournaments(id) on delete cascade,
  match_id      uuid not null,
  code          text not null,
  -- 誰が記入したか（表示用。消えた選手は null になるだけで、コードは残る）
  set_by        uuid references players(id) on delete set null,
  updated_at    timestamptz not null default now(),
  -- 1試合につき1つ。書き直すと上書きされる
  primary key (tournament_id, match_id),
  constraint room_code_not_blank check (btrim(code) <> ''),
  constraint room_code_length check (char_length(code) <= 50)
);

-- チャットでもめたときに、当事者が運営へ知らせるための報告。
-- 未対応（resolved_at is null）のものがある大会は、運営の画面で大会カードと
-- 対戦表の該当試合に印が出る。
create table if not exists match_chat_reports (
  id            uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references tournaments(id) on delete cascade,
  match_id      uuid not null,
  reporter_id   uuid not null references players(id) on delete cascade,
  body          text not null,
  created_at    timestamptz not null default now(),
  -- 対応済みにした時刻と運営。null なら未対応（＝印を出す）
  resolved_at   timestamptz,
  resolved_by   uuid references players(id) on delete set null,
  constraint report_body_not_blank check (btrim(body) <> ''),
  constraint report_body_length check (char_length(body) <= 500)
);

-- 選手ページからの通報。対戦チャットの報告（上の match_chat_reports）とは別物で、
-- あちらが「この対戦でもめている」を運営へ知らせるものなのに対し、こちらは
-- 「この人が規約に反している」を知らせる。大会を誰でも開けるようにした結果、
-- 対戦の当事者どうしという入口だけでは足りなくなったため足した。
--
-- resolved_at が null のものが「まだ運営が見ていない通報」で、画面が数えるのも
-- 印を出すのもこれだけ。対応すると resolution に結末（'banned' か 'dismissed'）が入る。
--
-- 【自動でBANはしない】通報が player_ban_threshold() 人ぶん集まると、持ち主の画面に
-- 「BAN対象」として並ぶ。止めるかどうかを決めるのは人で、DBは数えるだけ。
-- 自動で消す作りにすると、結託した数アカウントで無実の選手を消せてしまう。
--
-- 【消せない】GRANT に delete を与えていない。通報した本人にも取り消させない ──
-- 「通報しては取り下げる」を繰り返せると嫌がらせの道具になる。判断は運営が行い、
-- 却下（dismissed）として記録に残す。
create table if not exists player_reports (
  id          uuid primary key default gen_random_uuid(),
  target_id   uuid not null references players(id) on delete cascade,
  reporter_id uuid not null references players(id) on delete cascade,
  -- 分類。画面の選択肢と1対1で対応する（js/app.js の REPORT_REASONS）
  reason      text not null,
  -- 具体的な状況。任意だが、これが無い通報は運営が判断できないので画面では促す
  body        text,
  created_at  timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references players(id) on delete set null,
  resolution  text,
  constraint player_reports_not_self check (target_id <> reporter_id),
  constraint player_reports_reason_check check (
    reason in ('harassment', 'cheating', 'impersonation', 'inappropriate', 'spam', 'other')
  ),
  constraint player_reports_body_length check (body is null or char_length(body) <= 500),
  constraint player_reports_resolution_check check (
    resolution is null or resolution in ('banned', 'dismissed')
  )
);

-- 大会そのものへの通報。宛先はサイト全体の運営。
--
-- 大会は誰でも開ける。開いたきり進行しない大会、結果が明らかにおかしい大会、
-- 規約に反する内容の大会 ── どれもその大会の運営に言っても始まらない
-- （言う相手が当の本人であることが多い）ので、選手への通報とは別に受け口を作る。
--
-- 【自動では何も起きない】積み上がると運営の画面に並ぶだけで、大会を消すかどうかを
-- 決めるのは人。自動で消すと、結託した数アカウントで正当な大会を潰せてしまう。
create table if not exists tournament_reports (
  id            uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references tournaments(id) on delete cascade,
  reporter_id   uuid not null references players(id) on delete cascade,
  -- 分類。選手への通報と同じ選択肢にそろえてある（js/app.js の REPORT_REASONS）。
  -- 別の言葉を並べると、通報する側が「どちらの画面から出すか」で迷う。
  reason        text not null,
  -- 具体的な状況。任意だが、これが無い通報は運営が判断できないので画面では促す
  body          text,
  created_at    timestamptz not null default now(),
  resolved_at   timestamptz,
  resolved_by   uuid references players(id) on delete set null,
  resolution    text,
  constraint tournament_reports_reason_check check (
    reason in ('harassment', 'cheating', 'impersonation', 'inappropriate', 'spam', 'other')
  ),
  constraint tournament_reports_body_length check (body is null or char_length(body) <= 500),
  constraint tournament_reports_resolution_check check (
    resolution is null or resolution in ('deleted', 'dismissed')
  )
);

-- 運営が「公開する」を押した瞬間のランキングのスナップショット。
-- 常時計算するスコアは保存しないという設計原則（doc/design.md 6章）を維持する。
--
-- 集計期間は運営がカレンダーで選んだ開始日・終了日そのもの（片方だけ・両方とも
-- 省略も可、省略側は無制限）。period_months は移行前の「直近Nか月」形式の名残で、
-- 古い公開データの表示にだけ使う（新規の公開では書き込まない）。
create table if not exists published_rankings (
  id            uuid primary key default gen_random_uuid(),
  published_at  timestamptz not null default now(),
  period_months int,
  period_start  date,
  period_end    date,
  data          jsonb not null
);

-- ホーム画面に出す運営からのお知らせ。運営だけが投稿・編集・削除できる。
-- pinned を先頭に、あとは新しい順で並べる。
create table if not exists announcements (
  id          uuid primary key default gen_random_uuid(),
  title       text not null,
  body        text not null default '',
  -- お知らせに添える画像。Storageの images バケットに置いた公開URL
  image_url   text,
  pinned      boolean not null default false,
  created_by  uuid references players(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint announcements_title_not_blank check (btrim(title) <> '')
);

create index if not exists matches_tournament_idx on matches (tournament_id);
create index if not exists matches_winner_idx     on matches (winner_id);
create index if not exists matches_loser_idx      on matches (loser_id);
create index if not exists matches_winner_team_idx on matches (winner_team_id);
create index if not exists matches_loser_team_idx  on matches (loser_team_id);
create index if not exists entries_player_idx     on tournament_entries (player_id);
create index if not exists entries_team_idx       on tournament_entries (team_id);
create index if not exists teams_tournament_idx   on tournament_teams (tournament_id);
create index if not exists chat_room_idx          on match_chat_messages (tournament_id, match_id, created_at);
-- 画面が見るのはほぼ「未対応の報告」だけなので、そこに絞る
create index if not exists reports_open_idx       on match_chat_reports (tournament_id) where resolved_at is null;
create index if not exists player_reports_open_idx on player_reports (target_id) where resolved_at is null;
create index if not exists players_banned_idx     on players (id) where banned_at is not null;

-- 選手検索（players.search_text）。前方一致ではなく部分一致なので、普通のbtreeでは
-- 効かない。三文字組（trigram）の索引を張る。
--
-- 【ここで失敗したら、この2文は飛ばしてよい】拡張機能の置き場所は環境によって違い
-- （Supabaseは extensions スキーマに置く運用）、gin_trgm_ops が見つからないことがある。
-- その場合は `with schema extensions` を付け、opclass も extensions.gin_trgm_ops と
-- 書く。どちらも通らなければ索引無しで構わない ── 検索は全表走査になるが結果は同じで、
-- 数千人までは体感の差も出ない。search_text の列さえあれば機能は動く。
create extension if not exists pg_trgm;
create index if not exists players_search_trgm on players using gin (search_text gin_trgm_ops);

-- 【同じ人からの連投を1件に潰す】BANの判定は「何件届いたか」ではなく
-- 「何人から届いたか」で行う。1人が10回押しても1件にしかならないようにしておかないと、
-- 閾値の意味が無くなる。未対応のものだけを対象にしているのは、一度運営が見終えた
-- あとの別件を通報できなくならないようにするため（却下されたら、また通報できる）。
create unique index if not exists player_reports_open_uniq
  on player_reports (target_id, reporter_id) where resolved_at is null;

-- 大会への通報。画面が見るのはほぼ「未対応」だけなので、そこに絞る。
-- 連投を1件に潰す考え方は player_reports と同じ（数えるのは人数であって件数ではない）。
create index if not exists tournament_reports_open_idx
  on tournament_reports (tournament_id) where resolved_at is null;
create unique index if not exists tournament_reports_open_uniq
  on tournament_reports (tournament_id, reporter_id) where resolved_at is null;
create index if not exists tournaments_status_idx on tournaments (status);
create index if not exists rankings_published_idx on published_rankings (published_at desc);
create index if not exists announcements_order_idx on announcements (pinned desc, created_at desc);

-- ---------------------------------------------------------------------------
-- 管理者判定
--
-- playersに対するポリシーの中でplayersを普通にSELECTすると、そのSELECT自体が
-- 再びポリシー評価を呼んで無限再帰になる。security definer関数は所有者権限で
-- 実行されRLSを迂回するため、この再帰を断ち切れる。
-- search_pathを固定するのは、呼び出し側の検索パスを差し替えて別のplayersテーブルを
-- 参照させる攻撃を防ぐため。
-- ---------------------------------------------------------------------------

-- サイトの持ち主か。ランキングの公開と順位発表の画面だけがこれを見る。
create or replace function is_owner() returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  select exists (
    select 1 from players
    where user_id = auth.uid() and role = 'owner'
  );
$$;

-- サイト全体の運営か。owner も含む（持ち主が運営でないと、あらゆる画面から
-- 締め出されてしまう）。大会ごとの判定は下の is_tournament_admin を使うこと ──
-- これは「すべての大会を触れる人か」という、より強い問いになっている。
create or replace function is_admin() returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  select exists (
    select 1 from players
    where user_id = auth.uid() and role in ('admin', 'owner')
  );
$$;

-- いま操作している人が利用停止（BAN）中か。
--
-- 停止中にできなくなるのは「新しく関わること」だけ ── エントリー・大会作成・
-- 対戦チャットへの書き込み・プロフィールの編集・通報。進行中の対戦のゲームカウント
-- 入力（report_match_result）とエントリーの取り消しは通す。ここを止めると、
-- 停止された人と当たっている相手が対戦表の中で立ち往生する（巻き添えを作らない）。
create or replace function is_banned() returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  select exists (
    select 1 from players
    where user_id = auth.uid() and banned_at is not null
  );
$$;

-- BAN対象として運営の画面に並べる人数のしきい値。
-- 関数にしてあるのは、変えたくなったときに直す場所を1か所にするため
-- （画面側は js/state.js の BAN_THRESHOLD が同じ数を持つ。変えるときは両方）。
create or replace function player_ban_threshold() returns int
  language sql
  immutable
as $$
  select 3;
$$;

-- 呼び出し元の選手行のid（未登録ならnull）。ポリシーとクライアントの両方から使う。
create or replace function current_player_id() returns uuid
  language sql
  security definer
  stable
  set search_path = public
as $$
  select id from players where user_id = auth.uid();
$$;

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

-- この大会を管理できるか。大会にぶら下がるものの書き込みは、すべてこれで判定する。
--
-- サイト全体の運営（admin / owner）はどの大会にも通る。それ以外は
-- tournament_organizers に名前が入っている大会だけ。
-- security definer なのは、これを呼ぶポリシー自身が tournament_organizers の
-- 読み取りポリシーに引っかからないようにするため。
create or replace function is_tournament_admin(p_tournament_id uuid)
  returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  select is_admin() or exists (
    select 1 from tournament_organizers o
    where o.tournament_id = p_tournament_id
      and o.player_id = current_player_id()
  );
$$;

-- その大会を世間に出してよいか。準備中（draft）の大会は運営にしか見えない。
--
-- 大会は作った瞬間から draft で、公開するのは運営が押したとき（js/entries.js の
-- adminControls）。それまでは名前も日付もルールも、選手にもゲストにも返さない ──
-- 画面から隠すだけでは、URLを直に叩けば読めてしまう。
--
-- 大会にぶら下がるもの（エントリー・チーム・運営・対戦表）の閲覧ポリシーも
-- これを通す。大会本体だけ隠しても、チーム名や出場者がそのまま読めるなら
-- 隠したことにならない。
-- security definer なのは、中で見る tournaments 自身の閲覧ポリシーに
-- 引っかからないようにするため（掛かると draft が見えず、常に真になってしまう）。
create or replace function is_tournament_visible(p_tournament_id uuid)
  returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  -- case にしているのは、評価の順を確実にするため。or で並べると、どちらを先に
  -- 見るかは実行計画しだいで、行ごとに is_tournament_admin（さらにその中で
  -- players の参照）が走ることになりかねない。公開済みの大会が大多数なので、
  -- 主キー1回の確認で済ませられる側を必ず先に見る。
  select case
    when exists (
      select 1 from tournaments t
      where t.id = p_tournament_id
        and (t.status <> 'draft' or t.created_by = current_player_id())
    ) then true
    else is_tournament_admin(p_tournament_id)
  end;
$$;

-- 大会を作った人を必ずその大会の運営にする。
--
-- クライアントから2回に分けて書くと、大会だけ出来て運営が入らない状態が
-- 起こりうる（通信が途中で切れた、など）。そうなると作った本人が自分の大会を
-- 編集できなくなるので、DB側で必ず同じトランザクションに入れる。
create or replace function tournaments_add_creator_organizer()
  returns trigger
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_me uuid;
begin
  v_me := current_player_id();
  if v_me is not null then
    insert into tournament_organizers (tournament_id, player_id)
      values (new.id, v_me)
      on conflict do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists tournaments_creator_organizer on tournaments;
create trigger tournaments_creator_organizer
  after insert on tournaments
  for each row execute function tournaments_add_creator_organizer();

-- ---------------------------------------------------------------------------
-- 対戦カードごとのチャットの参加資格
--
-- ブラケットはJSONBなので、ポリシーから「この試合に出ているのは誰か」を引くには
-- JSONを辿る必要がある。取り出しをここに切り出して、ポリシー側を短く保つ。
-- ---------------------------------------------------------------------------

create or replace function bracket_match(p_tournament_id uuid, p_match_id uuid)
  returns jsonb
  language sql
  security definer
  stable
  set search_path = public
as $$
  select m
  from brackets b,
       jsonb_array_elements(b.data->'rounds') as r,
       jsonb_array_elements(r->'matches') as m
  where b.tournament_id = p_tournament_id
    and m->>'id' = p_match_id::text
  limit 1;
$$;

-- その試合の当事者（どちらかの枠のメンバー）か運営なら true。
-- チャットに入れるか、ゲームカウントを報告できるか、の両方の判定に使う。
--
-- 当事者の判定は「出場枠」で行う。tournament_entries の coalesce(team_id, player_id) が
-- ブラケットのスロットに入っているIDなので、個人戦でもチーム戦でも同じ式で済む
-- （チーム戦ではメンバー全員が同じ扱いになる）。
--
-- 両方の枠が埋まっていることを運営にも求めるのは、相手のいない部屋を作らせないため。
-- BYE・対戦カード未確定の試合、そして存在しない match_id はこの条件で落ちる。
create or replace function is_match_participant(p_tournament_id uuid, p_match_id uuid)
  returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  with m as (select bracket_match(p_tournament_id, p_match_id) as j)
  select
    (select j->>'player1Id' is not null and j->>'player2Id' is not null from m)
    and (
      is_tournament_admin(p_tournament_id)
      or exists (
        select 1
        from tournament_entries e, m
        where e.tournament_id = p_tournament_id
          and e.player_id = current_player_id()
          and coalesce(e.team_id, e.player_id) in (
            (m.j->>'player1Id')::uuid,
            (m.j->>'player2Id')::uuid
          )
      )
    );
$$;

-- チャットのポリシーから使う別名（意味を読みやすくするためだけのもの）。
create or replace function can_use_match_chat(p_tournament_id uuid, p_match_id uuid)
  returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  select is_match_participant(p_tournament_id, p_match_id);
$$;

-- 呼び出し元がこの大会で入る「出場枠」（個人戦は選手ID、チーム戦はチームID）。
create or replace function my_entrant_id(p_tournament_id uuid)
  returns uuid
  language sql
  security definer
  stable
  set search_path = public
as $$
  select coalesce(e.team_id, e.player_id)
  from tournament_entries e
  where e.tournament_id = p_tournament_id
    and e.player_id = current_player_id();
$$;

-- その試合がブラケットの何番目の回戦にあるか（0始まり）。
create or replace function bracket_round_index(p_tournament_id uuid, p_match_id uuid)
  returns int
  language sql
  security definer
  stable
  set search_path = public
as $$
  select (r.ord - 1)::int
  from brackets b,
       jsonb_array_elements(b.data->'rounds') with ordinality as r(j, ord),
       jsonb_array_elements(r.j->'matches') as m
  where b.tournament_id = p_tournament_id
    and m->>'id' = p_match_id::text
  limit 1;
$$;

-- その試合の回戦が開始されているか。運営の合図が出るまで選手は報告できない。
create or replace function round_is_started(p_tournament_id uuid, p_match_id uuid)
  returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  select exists (
    select 1 from tournament_rounds
    where tournament_id = p_tournament_id
      and round_index = bracket_round_index(p_tournament_id, p_match_id)
      and started_at is not null
  );
$$;

-- 書き込みを受け付ける状態か。勝敗が確定した試合は読むだけにする
-- （直前のやりとりを見返してスコアの行き違いを確かめられるよう、閲覧は残す）。
create or replace function match_chat_is_open(p_tournament_id uuid, p_match_id uuid)
  returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  select coalesce((bracket_match(p_tournament_id, p_match_id)->>'confirmed')::boolean, false) = false;
$$;

-- ---------------------------------------------------------------------------
-- 定員の強制
--
-- クライアント側で「残り枠があるか」を確認してからINSERTする方式は、2人が同時に
-- 押したときに両方とも通ってしまう。大会行をFOR UPDATEでロックしてから数えることで、
-- 同じ大会へのエントリーを直列化して超過を防ぐ。
--
-- 行単位のBEFORE INSERTではなく「文単位のAFTER INSERT」で、挿入後の最終人数を見る。
-- 行単位だと次の2つの問題があった:
--   1. 締切時にシード順を upsert（INSERT ... ON CONFLICT）で書き戻すと、
--      既存行の更新であってもINSERTトリガーが発火し、定員ちょうどまで埋まった大会が
--      「定員に達しています」で締め切れなくなる。
--   2. 行単位トリガーから見た count(*) には、同じINSERT文で挿入中の行が含まれない。
--      そのため一括挿入では全行が「まだ0人」と判定され、定員が素通りしていた。
-- AFTER INSERT の遷移テーブルなら、何行まとめて入っても最終状態だけを1回検査できる。
--
-- チーム大会の定員は「チーム数」で数える。行をそのまま数えると16チーム32人が
-- 定員16に対して32と判定され、正しいエントリーが弾かれてしまう。
-- coalesce(team_id, player_id) なら、個人戦は人数・チーム戦はチーム数になる。
-- ---------------------------------------------------------------------------

create or replace function enforce_entry_capacity() returns trigger
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  rec record;
  cap int;
  cnt int;
begin
  for rec in select distinct tournament_id from new_entries loop
    -- 同じ大会への同時エントリーを直列化する（ロックしてから数える）
    select capacity into cap from tournaments where id = rec.tournament_id for update;
    if cap is not null then
      select count(distinct coalesce(team_id, player_id)) into cnt
        from tournament_entries where tournament_id = rec.tournament_id;
      if cnt > cap then
        raise exception 'この大会は定員（%）に達しています。', cap using errcode = 'check_violation';
      end if;
    end if;
  end loop;

  return null;
end;
$$;

drop trigger if exists entries_capacity_trigger on tournament_entries;
create trigger entries_capacity_trigger
  after insert on tournament_entries
  referencing new table as new_entries
  for each statement execute function enforce_entry_capacity();

create or replace function touch_bracket_updated_at() returns trigger
  language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists brackets_touch_trigger on brackets;
create trigger brackets_touch_trigger
  before update on brackets
  for each row execute function touch_bracket_updated_at();

drop trigger if exists announcements_touch_trigger on announcements;
create trigger announcements_touch_trigger
  before update on announcements
  for each row execute function touch_bracket_updated_at();

-- ---------------------------------------------------------------------------
-- 権限（列単位）
--
-- Supabaseは新規テーブルにanon/authenticatedへの広い権限を自動で与えるので、
-- まず全部剥がしてから必要なものだけ戻す。
--
-- playersのUPDATEを列単位で絞るのが要点。roleとuser_idを更新可能列から外すことで、
-- 一般ユーザーが自分をadminに昇格させたり、他人のアカウントを自分の行に
-- 付け替えたりできなくなる。RLSポリシーは「どの行か」しか制御できず、
-- 「どの列か」は制御できないため、この2段構えが必要になる。
-- 特権的な変更は下部のRPC関数からのみ行う。
-- ---------------------------------------------------------------------------

revoke all on all tables in schema public from anon, authenticated;

-- 閲覧は全員（ログアウト状態のゲストを含む）
-- players だけは読める列を1つずつ挙げ、非公開の discord_id を外してある。
-- RLSは「どの行か」しか絞れないので、列を隠すのは GRANT の仕事になる。
--
-- 【players に列を足したら、ここにも足すこと】足さないと画面から読めない
-- （42501 になる）。逆に discord_id は決して足さないこと。
-- insert / update の GRANT は元から列ごとなので、discord_id は書き込めない。
grant select (id, user_id, display_name, past_names, game_account_id, bio, avatar_url,
              main_characters, sns_x, sns_twitch, sns_youtube, role, created_at,
              banned_at, banned_by, search_text, reading)
  on players to anon, authenticated;

grant select on tournaments, tournament_teams, tournament_entries, brackets, matches, tournament_rounds, published_rankings, announcements
  to anon, authenticated;

-- 報告はポリシー側で運営と本人に絞る。anon にも select を与えるのは、
-- ゲストの読み込み（js/db.js の loadAll）が権限エラーで止まらないようにするため
-- （ポリシーのどちらの条件も満たさないので、返るのは常に0件）。
grant select on match_chat_reports to anon, authenticated;

-- ルームコード。サイトで配っていた頃の記録で、読めるのは当事者と運営だけ（ポリシーで絞る）。
grant select on match_room_codes to anon, authenticated;

-- 選手行の作成。idとroleは指定させない（roleは既定値'player'が入る）
grant insert (user_id, display_name, past_names, game_account_id, bio, avatar_url,
              main_characters, sns_x, sns_twitch, sns_youtube, reading)
  on players to authenticated;

-- プロフィールの編集。roleとuser_idは意図的に含めない
grant update (display_name, past_names, game_account_id, bio, avatar_url,
              main_characters, sns_x, sns_twitch, sns_youtube, reading)
  on players to authenticated;

grant delete on players to authenticated;

-- 【大会まわりの表に insert / update を足さないこと】大会の作成・エントリー・進行・結果は
-- Discordのボットが service_role で書く（下の bot_ 関数）。利用者がサイトの外から直接
-- 書き込めてしまわないよう、許可そのものを与えない。下のポリシーのうち、大会まわりの
-- 書き込みのものは、許可が無いので今は効いていない（戻すときのために残してある）。
grant insert, update, delete on published_rankings, announcements to authenticated;
grant delete on tournaments to authenticated;

-- 大会ごとの運営。誰が運営かは大会ページに出すので閲覧は全員に開ける。
grant select on tournament_organizers to anon, authenticated;

-- 対戦カードのチャットだけは anon に何も与えない（当事者と運営に閉じる）。
-- チャットも、そこからの運営への報告も今は使っておらず、過去の分を読めるだけ。
grant select on match_chat_messages to authenticated;

-- 選手ページからの通報。anon への select はゲストの読み込みを止めないため
-- （ポリシーのどちらの条件も満たさないので、返るのは常に0件）。
-- update / delete は誰にも与えない ── 対応済みにするのも却下するのも、
-- 運営だけが通れるRPC（admin_set_player_ban / admin_dismiss_player_reports）から行う。
grant select on player_reports to anon, authenticated;
grant insert on player_reports to authenticated;

-- 大会への通報。anon への select はゲストの読み込みを止めないため
-- （ポリシーを満たさないので返るのは常に0件）。
grant select on tournament_reports to anon, authenticated;
grant insert on tournament_reports to authenticated;

-- ---------------------------------------------------------------------------
-- 行レベルセキュリティ
-- ---------------------------------------------------------------------------

alter table players             enable row level security;
alter table tournaments         enable row level security;
alter table tournament_teams    enable row level security;
alter table tournament_entries  enable row level security;
alter table brackets            enable row level security;
alter table tournament_rounds   enable row level security;
alter table matches             enable row level security;
alter table published_rankings  enable row level security;
alter table announcements       enable row level security;
alter table match_chat_messages enable row level security;
alter table match_chat_reports  enable row level security;
alter table match_room_codes    enable row level security;
alter table tournament_organizers enable row level security;
alter table player_reports      enable row level security;
alter table tournament_reports  enable row level security;

-- ---- players ----

drop policy if exists players_select on players;
create policy players_select on players
  for select to anon, authenticated
  using (true);

-- 自分のアカウントに紐づく行だけ作れる。運営は代理登録もできる（user_id = null）
drop policy if exists players_insert on players;
create policy players_insert on players
  for insert to authenticated
  with check (user_id = auth.uid() or is_admin());

-- 自分の行、または運営なら全行。更新できる「列」は上のGRANTで絞ってある。
--
-- 利用停止中は本人の編集だけを止める（名前・自己紹介・アイコンを差し替えて
-- 回れなくするため）。運営は停止中の人のプロフィールも直せる ── 不適切な
-- 自己紹介やアイコンを消すのは、停止したあとにこそ必要になる。
drop policy if exists players_update on players;
create policy players_update on players
  for update to authenticated
  using ((user_id = auth.uid() and not is_banned()) or is_admin())
  with check ((user_id = auth.uid() and not is_banned()) or is_admin());

drop policy if exists players_delete on players;
create policy players_delete on players
  for delete to authenticated
  using (is_admin());

-- ---- tournaments ----

-- 準備中（draft）の大会は運営にしか返さない。運営が公開するまで、選手にも
-- ゲストにも「その大会がある」ことすら知られない（is_tournament_visible の説明を参照）。
--
-- 【created_by を見ている理由】大会の作成は insert ... returning で行う
-- （js/db.js の createTournament）。returning で返る行にもこのポリシーが掛かるが、
-- 作った人を運営に入れるのは after insert のトリガなので、その時点ではまだ
-- tournament_organizers に行が無い ── is_tournament_admin だけで判定すると、
-- サイト全体の運営でない人は自分が作った大会を受け取れずに失敗する。
-- 作った本人にはいつでも見えるべきものでもあるので、ここで直接見る。
drop policy if exists tournaments_select on tournaments;
create policy tournaments_select on tournaments
  for select to anon, authenticated
  using (
    status <> 'draft'
    or created_by = current_player_id()
    or is_tournament_admin(id)
  );

-- 選手登録さえ済んでいれば誰でも大会を作れる。作った人はトリガで
-- その大会の運営に入るので、作った直後から編集・削除できる。
-- 利用停止中の人だけは作れない。
drop policy if exists tournaments_insert on tournaments;
create policy tournaments_insert on tournaments
  for insert to authenticated
  with check (current_player_id() is not null and not is_banned());

drop policy if exists tournaments_update on tournaments;
create policy tournaments_update on tournaments
  for update to authenticated
  using (is_tournament_admin(id))
  with check (is_tournament_admin(id));

drop policy if exists tournaments_delete on tournaments;
-- 終わった大会は記録として残すので、消せるのはサイト運営だけ。
-- 大会の運営が中止するときは、ボットの bot_delete_tournament を通る。
create policy tournaments_delete on tournaments
  for delete to authenticated
  using (is_admin());

-- ---- tournament_organizers ----

drop policy if exists organizers_select on tournament_organizers;
create policy organizers_select on tournament_organizers
  for select to anon, authenticated
  using (is_tournament_visible(tournament_id));

-- 運営の付け外しができるのは、その大会の運営自身とサイト全体の運営。
drop policy if exists organizers_write on tournament_organizers;
create policy organizers_write on tournament_organizers
  for all to authenticated
  using (is_tournament_admin(tournament_id))
  with check (is_tournament_admin(tournament_id));

-- ---- tournament_teams ----

drop policy if exists teams_select on tournament_teams;
create policy teams_select on tournament_teams
  for select to anon, authenticated
  using (is_tournament_visible(tournament_id));

-- 一般ユーザーの経路は下のRPC（enter_tournament_as_team / cancel_team_entry）に
-- 限定する。RPCは security definer なのでRLSを通らない。直接の書き込みは運営だけ。
drop policy if exists teams_write on tournament_teams;
create policy teams_write on tournament_teams
  for all to authenticated
  using (is_tournament_admin(tournament_id))
  with check (is_tournament_admin(tournament_id));

-- ---- tournament_entries ----

drop policy if exists entries_select on tournament_entries;
create policy entries_select on tournament_entries
  for select to anon, authenticated
  using (is_tournament_visible(tournament_id));

-- 自分の選手行で、募集中の大会にだけエントリーできる。
-- チーム戦は申し込んだ人が相方の行も入れる必要があるので、このポリシーでは通らない。
-- 代わりに enter_tournament_as_team（security definer）を通す。
--
-- 利用停止中はエントリーできない。取り消し（下の entries_delete）は止めていない ──
-- 停止された人が募集中の大会から自分で抜けられなくなると、運営が1件ずつ外して回ることになる。
drop policy if exists entries_insert on tournament_entries;
create policy entries_insert on tournament_entries
  for insert to authenticated
  with check (
    is_tournament_admin(tournament_id)
    or (
      player_id = current_player_id()
      and not is_banned()
      and exists (
        select 1 from tournaments t
        where t.id = tournament_id and t.status = 'recruiting'
      )
    )
  );

-- 取り消せるのは募集中の間だけ（組み合わせが決まった後に抜けられると困る）
drop policy if exists entries_delete on tournament_entries;
create policy entries_delete on tournament_entries
  for delete to authenticated
  using (
    is_tournament_admin(tournament_id)
    or (
      player_id = current_player_id()
      and exists (
        select 1 from tournaments t
        where t.id = tournament_id and t.status = 'recruiting'
      )
    )
  );

-- シードの設定は運営のみ
drop policy if exists entries_update on tournament_entries;
create policy entries_update on tournament_entries
  for update to authenticated
  using (is_tournament_admin(tournament_id))
  with check (is_tournament_admin(tournament_id));

-- ---- brackets / matches / published_rankings ----

-- 運営が参加者を直接選ぶ大会では、作成した時点でブラケットまで出来ている。
-- 公開前に組み合わせを見られてしまわないよう、ここも大会と同じ見え方にそろえる。
drop policy if exists brackets_select on brackets;
create policy brackets_select on brackets
  for select to anon, authenticated using (is_tournament_visible(tournament_id));

drop policy if exists brackets_write on brackets;
create policy brackets_write on brackets
  for all to authenticated
  using (is_tournament_admin(tournament_id))
  with check (is_tournament_admin(tournament_id));

-- 試合結果も大会と同じ見え方にそろえる。運営が参加者を直接選んだ大会は公開前から
-- 対戦表を持てるので、公開せずに回戦を始めることもできてしまう。そこで漏れないよう、
-- ぶら下がるものは例外なく is_tournament_visible を通す。
drop policy if exists matches_select on matches;
create policy matches_select on matches
  for select to anon, authenticated using (is_tournament_visible(tournament_id));

drop policy if exists matches_write on matches;
create policy matches_write on matches
  for all to authenticated
  using (is_tournament_admin(tournament_id))
  with check (is_tournament_admin(tournament_id));

drop policy if exists rankings_select on published_rankings;
create policy rankings_select on published_rankings
  for select to anon, authenticated using (true);

-- ランキングの公開はサイトの持ち主だけ。大会は誰でも開けるが、
-- 全大会を横断して順位を決める操作は持ち主に閉じておく。
drop policy if exists rankings_write on published_rankings;
create policy rankings_write on published_rankings
  for all to authenticated using (is_owner()) with check (is_owner());

-- ---- announcements ----

drop policy if exists announcements_select on announcements;
create policy announcements_select on announcements
  for select to anon, authenticated using (true);

drop policy if exists announcements_write on announcements;
create policy announcements_write on announcements
  for all to authenticated using (is_admin()) with check (is_admin());

-- ---- match_chat_messages ----
--
-- 他のテーブルと違い、ゲスト（anon）には一切見せない。

drop policy if exists chat_select on match_chat_messages;
create policy chat_select on match_chat_messages
  for select to authenticated
  using (can_use_match_chat(tournament_id, match_id));

-- 自分の名前でしか書けない。確定した試合は運営だけが書ける（介入のため）。
-- 利用停止中は書き込めない（読むのは止めない ── 運営とのやり取りの経緯は本人にも残す）。
drop policy if exists chat_insert on match_chat_messages;
create policy chat_insert on match_chat_messages
  for insert to authenticated
  with check (
    player_id = current_player_id()
    and not is_banned()
    and can_use_match_chat(tournament_id, match_id)
    and (is_tournament_admin(tournament_id) or match_chat_is_open(tournament_id, match_id))
  );

-- 削除は運営だけ（不適切な発言の取り消し）。本人にも消させない。
-- 消えた発言を巡って「言った/言わない」になるより、運営が判断する形にする。
drop policy if exists chat_delete on match_chat_messages;
create policy chat_delete on match_chat_messages
  for delete to authenticated
  using (is_tournament_admin(tournament_id));

-- ---- tournament_rounds ----
--
-- 配信台と開始状態は誰が見てもよい（選手も観戦者も、どこで何が始まったか知りたい）。
-- 決められるのは運営だけ。

drop policy if exists rounds_select on tournament_rounds;
create policy rounds_select on tournament_rounds
  for select to anon, authenticated
  using (is_tournament_visible(tournament_id));

drop policy if exists rounds_write on tournament_rounds;
create policy rounds_write on tournament_rounds
  for all to authenticated
  using (is_tournament_admin(tournament_id))
  with check (is_tournament_admin(tournament_id));

-- ---- match_room_codes ----
--
-- 部屋のコードは当事者と運営だけが見る。観戦者に見せると、無関係の人が
-- 部屋に入って来られてしまう。

drop policy if exists room_codes_select on match_room_codes;
create policy room_codes_select on match_room_codes
  for select to anon, authenticated
  using (is_match_participant(tournament_id, match_id));

drop policy if exists room_codes_insert on match_room_codes;
create policy room_codes_insert on match_room_codes
  for insert to authenticated
  with check (is_match_participant(tournament_id, match_id));

drop policy if exists room_codes_update on match_room_codes;
create policy room_codes_update on match_room_codes
  for update to authenticated
  using (is_match_participant(tournament_id, match_id))
  with check (is_match_participant(tournament_id, match_id));

drop policy if exists room_codes_delete on match_room_codes;
create policy room_codes_delete on match_room_codes
  for delete to authenticated
  using (is_match_participant(tournament_id, match_id));

-- ---- match_chat_reports ----
--
-- 読めるのは運営と、自分が出した報告の本人だけ。本人にも見せるのは
-- 「報告が届いているか」を画面で確かめられるようにするため。

drop policy if exists reports_select on match_chat_reports;
create policy reports_select on match_chat_reports
  for select to anon, authenticated
  using (is_tournament_admin(tournament_id) or reporter_id = current_player_id());

-- 報告できるのは その試合のチャットを使える人（＝当事者）だけ。自分の名前でのみ。
drop policy if exists reports_insert on match_chat_reports;
create policy reports_insert on match_chat_reports
  for insert to authenticated
  with check (
    reporter_id = current_player_id()
    and can_use_match_chat(tournament_id, match_id)
  );

-- 対応済みにできるのは運営だけ。書き換えられる列は上のGRANTで絞ってある
drop policy if exists reports_update on match_chat_reports;
create policy reports_update on match_chat_reports
  for update to authenticated
  using (is_tournament_admin(tournament_id))
  with check (is_tournament_admin(tournament_id));

-- ---- player_reports ----

-- 読めるのは運営と、自分が出した通報だけ。
-- 通報された本人には見せない ── 誰が通報したかが分かると報復の材料になる。
drop policy if exists player_reports_select on player_reports;
create policy player_reports_select on player_reports
  for select to anon, authenticated
  using (is_admin() or reporter_id = current_player_id());

-- 自分の名前でしか通報できない。自分自身は通報できない（制約でも止めている）。
-- 停止中の人は通報できない ── 止められた腹いせに通報を撒く経路を残さない。
drop policy if exists player_reports_insert on player_reports;
create policy player_reports_insert on player_reports
  for insert to authenticated
  with check (
    reporter_id = current_player_id()
    and target_id <> reporter_id
    and not is_banned()
  );

-- update / delete のポリシーは意図的に置いていない（GRANT も与えていない）。
-- 対応済みにするのは admin_set_player_ban / admin_dismiss_player_reports からだけ。

-- ---- tournament_reports ----

-- 読めるのは運営と、自分が出した通報だけ。
-- 大会の運営には見せない ── 誰が通報したかが分かると報復の材料になる。
drop policy if exists tournament_reports_select on tournament_reports;
create policy tournament_reports_select on tournament_reports
  for select to anon, authenticated
  using (is_admin() or reporter_id = current_player_id());

-- 自分の名前でしか通報できない。停止中の人は通報できない
-- （止められた腹いせに通報を撒く経路を残さない）。
--
-- 【その大会の運営は自分の大会を通報できない】通報は「この大会に問題がある」と
-- 申し立てるもので、運営が自分の大会に出すのは筋が通らない。件数を自分で
-- 積み上げられる余地も残さない。画面側でも歯車の中身を出し分けている。
drop policy if exists tournament_reports_insert on tournament_reports;
create policy tournament_reports_insert on tournament_reports
  for insert to authenticated
  with check (
    reporter_id = current_player_id()
    and not is_banned()
    and not is_tournament_admin(tournament_id)
  );

-- update / delete のポリシーは意図的に置いていない。対応済みにするのは
-- admin_dismiss_tournament_reports からだけ。大会そのものを消せば、外部キーの
-- cascade で通報も一緒に消える。

-- ---------------------------------------------------------------------------
-- 運営専用の操作（RPC）
--
-- roleとuser_idはGRANTで更新不可にしてあるため、変更はここを通す。
-- 関数内で is_admin() を確認するので、一般ユーザーが呼んでも失敗する。
-- ---------------------------------------------------------------------------

-- 運営権限の付与・剥奪。
-- owner が絡む操作だけは owner にしか許さない（持ち主の権限を運営に降ろされたり、
-- 運営が自分を持ち主に格上げしたりできないようにする）。
create or replace function admin_set_player_role(target_player_id uuid, new_role text)
  returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_current text;
begin
  if not is_admin() then
    raise exception '運営権限が必要です。' using errcode = 'insufficient_privilege';
  end if;
  if new_role not in ('player', 'admin', 'owner') then
    raise exception '不正な権限です: %', new_role using errcode = 'check_violation';
  end if;

  select role into v_current from players where id = target_player_id;
  if not found then
    raise exception '対象の選手が見つかりません。' using errcode = 'no_data_found';
  end if;

  if (new_role = 'owner' or v_current = 'owner') and not is_owner() then
    raise exception 'サイトの持ち主の権限は、持ち主にしか変更できません。'
      using errcode = 'insufficient_privilege';
  end if;

  update players set role = new_role where id = target_player_id;
end;
$$;

-- 既存選手（代理登録された行）に本人のアカウントを対応付ける。
-- 移行してきた26人の初回だけ必要になる操作。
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

-- 本人が先に新規登録してしまい、過去の戦績を持つ古い行と二重になった場合の統合。
-- 新しい行(source)のアカウントとプロフィールを古い行(target)へ移し、新しい行を消す。
-- 戦績を失わないよう、sourceに試合記録がある場合は中断する。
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

-- 利用停止（BAN）のオン・オフ。
--
-- banned_at は列単位のGRANTから外してあるので、変更はここを通すしかない。
-- 停止しても解除しても、その人に届いていた未対応の通報はまとめて片付ける
-- （画面の「BAN対象」から消える。結末は resolution に残る）。
create or replace function admin_set_player_ban(target_player_id uuid, p_banned boolean)
  returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_role text;
  v_me   uuid;
begin
  if not is_admin() then
    raise exception '運営権限が必要です。' using errcode = 'insufficient_privilege';
  end if;

  select role into v_role from players where id = target_player_id;
  if not found then
    raise exception '対象の選手が見つかりません。' using errcode = 'no_data_found';
  end if;

  -- 持ち主は誰にも止められない（止められると、解除できる人がいなくなる）
  if v_role = 'owner' then
    raise exception 'サイトの持ち主は利用停止にできません。' using errcode = 'insufficient_privilege';
  end if;
  -- 運営どうしで止め合えないようにする
  if v_role = 'admin' and not is_owner() then
    raise exception '運営を利用停止にできるのは、サイトの持ち主だけです。'
      using errcode = 'insufficient_privilege';
  end if;

  v_me := current_player_id();

  if p_banned then
    update players set banned_at = now(), banned_by = v_me where id = target_player_id;
  else
    update players set banned_at = null, banned_by = null where id = target_player_id;
  end if;

  update player_reports
     set resolved_at = now(),
         resolved_by = v_me,
         resolution = case when p_banned then 'banned' else 'dismissed' end
   where target_id = target_player_id and resolved_at is null;
end;
$$;

-- 通報を却下する（停止はしない）。見終えた印だけを付けて一覧から下ろす。
create or replace function admin_dismiss_player_reports(target_player_id uuid)
  returns void
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  if not is_admin() then
    raise exception '運営権限が必要です。' using errcode = 'insufficient_privilege';
  end if;

  update player_reports
     set resolved_at = now(),
         resolved_by = current_player_id(),
         resolution = 'dismissed'
   where target_id = target_player_id and resolved_at is null;
end;
$$;

-- 認証済みユーザーだけがRPCを呼べるようにする
revoke all on function admin_set_player_role(uuid, text)   from anon, public;
revoke all on function admin_link_player_account(uuid, uuid) from anon, public;
revoke all on function admin_merge_players(uuid, uuid)     from anon, public;
revoke all on function admin_set_player_ban(uuid, boolean) from anon, public;
revoke all on function admin_dismiss_player_reports(uuid)  from anon, public;
grant execute on function admin_set_player_role(uuid, text)   to authenticated;
grant execute on function admin_link_player_account(uuid, uuid) to authenticated;
grant execute on function admin_merge_players(uuid, uuid)     to authenticated;
grant execute on function admin_set_player_ban(uuid, boolean) to authenticated;
grant execute on function admin_dismiss_player_reports(uuid)  to authenticated;

-- 大会への通報を「見た。問題なし」として畳む。
-- 大会そのものを消す場合はこれを呼ばなくてよい（tournaments を消せば cascade で消える）。
create or replace function admin_dismiss_tournament_reports(target_tournament_id uuid)
  returns void
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  if not is_admin() then
    raise exception '運営権限が必要です。' using errcode = 'insufficient_privilege';
  end if;

  update tournament_reports
     set resolved_at = now(),
         resolved_by = current_player_id(),
         resolution = 'dismissed'
   where tournament_id = target_tournament_id and resolved_at is null;
end;
$$;

revoke all on function admin_dismiss_tournament_reports(uuid) from anon, public;
grant execute on function admin_dismiss_tournament_reports(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- チームでのエントリー（RPC）
--
-- entries_insert ポリシーは「自分の選手行だけ」しか挿入させない。チーム戦では
-- 申し込んだ人が相方の行も入れる必要があるので、security definer の関数を通す。
-- 大会行を FOR UPDATE でロックしてから定員を数えるので、同時に申し込まれても
-- 定員を超えない（個人エントリーのトリガーと同じ考え方）。
-- ---------------------------------------------------------------------------

create or replace function enter_tournament_as_team(
  p_tournament_id uuid,
  p_team_name     text,
  p_member_ids    uuid[]
) returns uuid
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_me      uuid;
  v_name    text;
  v_members uuid[];
  v_status  text;
  v_type    text;
  v_cap     int;
  v_count   int;
  v_team_id uuid;
begin
  v_me := current_player_id();
  if v_me is null then
    raise exception '選手登録がまだのためエントリーできません。' using errcode = 'insufficient_privilege';
  end if;
  -- この関数は security definer でRLSを通らないので、停止の判定を自分で行う
  if is_banned() then
    raise exception 'このアカウントは利用を停止されているため、エントリーできません。'
      using errcode = 'insufficient_privilege';
  end if;

  v_name := btrim(coalesce(p_team_name, ''));
  if v_name = '' then
    raise exception 'チーム名を入力してください。' using errcode = 'check_violation';
  end if;
  if char_length(v_name) > 24 then
    raise exception 'チーム名は24文字までにしてください。' using errcode = 'check_violation';
  end if;

  select array_agg(distinct m) into v_members
    from unnest(coalesce(p_member_ids, '{}'::uuid[])) as m;
  if v_members is null or array_length(v_members, 1) <> 2 then
    raise exception 'チームはちょうど2人で登録してください。' using errcode = 'check_violation';
  end if;
  if not (v_me = any(v_members)) then
    raise exception '自分が入っていないチームは登録できません。' using errcode = 'insufficient_privilege';
  end if;
  if (select count(*) from players where id = any(v_members)) <> 2 then
    raise exception '選択された選手が見つかりません。' using errcode = 'no_data_found';
  end if;
  if exists (select 1 from players where id = any(v_members) and banned_at is not null) then
    raise exception '利用を停止されている選手とはチームを組めません。'
      using errcode = 'insufficient_privilege';
  end if;

  -- 同じ大会への同時エントリーを直列化する
  select status, match_type, capacity into v_status, v_type, v_cap
    from tournaments where id = p_tournament_id for update;
  if not found then
    raise exception '大会が見つかりません。' using errcode = 'no_data_found';
  end if;
  if v_status <> 'recruiting' then
    raise exception 'この大会は募集中ではありません。' using errcode = 'check_violation';
  end if;
  if v_type is distinct from '2v2' then
    raise exception 'この大会はチーム戦ではありません。' using errcode = 'check_violation';
  end if;

  if exists (
    select 1 from tournament_entries
    where tournament_id = p_tournament_id and player_id = any(v_members)
  ) then
    raise exception 'すでにこの大会にエントリーしている選手が含まれています。' using errcode = 'unique_violation';
  end if;

  if exists (
    select 1 from tournament_teams
    where tournament_id = p_tournament_id and name = v_name
  ) then
    raise exception 'このチーム名はすでに使われています。' using errcode = 'unique_violation';
  end if;

  -- 定員はチーム数で数える。挿入前に数えるので +1 して比べる
  if v_cap is not null then
    select count(distinct coalesce(team_id, player_id)) into v_count
      from tournament_entries where tournament_id = p_tournament_id;
    if v_count + 1 > v_cap then
      raise exception 'この大会は定員（%チーム）に達しています。', v_cap using errcode = 'check_violation';
    end if;
  end if;

  insert into tournament_teams (tournament_id, name)
    values (p_tournament_id, v_name)
    returning id into v_team_id;

  insert into tournament_entries (tournament_id, player_id, team_id)
    select p_tournament_id, m, v_team_id from unnest(v_members) as m;

  return v_team_id;
end;
$$;

-- チームのエントリー取り消し。メンバーなら誰でも取り消せる。
-- 2人組は片方が抜けた時点で成立しないので、「申し込んだ人だけ」に絞ると
-- その人が離脱したときに相方がチームを畳めなくなる。
create or replace function cancel_team_entry(p_team_id uuid)
  returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_me     uuid;
  v_tid    uuid;
  v_status text;
begin
  select tournament_id into v_tid from tournament_teams where id = p_team_id;
  if not found then
    raise exception 'チームが見つかりません。' using errcode = 'no_data_found';
  end if;

  select status into v_status from tournaments where id = v_tid for update;

  if not is_tournament_admin(v_tid) then
    v_me := current_player_id();
    if v_status <> 'recruiting' then
      raise exception '募集が締め切られているため取り消せません。' using errcode = 'check_violation';
    end if;
    if not exists (
      select 1 from tournament_entries where team_id = p_team_id and player_id = v_me
    ) then
      raise exception '自分が入っているチームではありません。' using errcode = 'insufficient_privilege';
    end if;
  end if;

  -- メンバーの entries 行は team_id の ON DELETE CASCADE で一緒に消える
  delete from tournament_teams where id = p_team_id;
end;
$$;

revoke all on function enter_tournament_as_team(uuid, text, uuid[]) from anon, public, authenticated;
revoke all on function cancel_team_entry(uuid)                      from anon, public, authenticated;
-- 2v2の大会は今は開けないので、利用者に実行権限を与えていない（関数は残してある）

-- ---------------------------------------------------------------------------
-- 対戦表への結果の反映
--
-- ブラケットのJSONを組み直す。触るのは「その試合の結果欄」と「勝者・敗者を送る先の枠」
-- だけで、それ以外はそのまま写す。js/bracket.js の applyWinner と同じ内容。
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

-- ---------------------------------------------------------------------------
-- ゲームカウントの入力（RPC）
--
-- 当事者のどちらが入力しても、その場で確定する。
--
-- かつては片方が報告し、相手が承認して初めて確定する形だった（一方的な入力で
-- 勝ち上がれないようにするため）。実際には、承認する側が席を外していたり
-- そのまま解散したりで、試合は終わっているのに表が進まない事態のほうが多く、
-- 進行を止める理由が「不正の防止」ではなく「片方が画面を見ていない」に
-- なっていた。食い違いは対戦チャットの「運営に報告」で運営に伝えてもらい、
-- 運営が結果を編集して直す（誤りが残り続けることはない）。
-- ---------------------------------------------------------------------------

create or replace function report_match_result(
  p_tournament_id     uuid,
  p_match_id          uuid,
  p_score             text,
  p_winner_entrant_id uuid
) returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_me         uuid;
  v_my_entrant uuid;
  v_m          jsonb;
  v_p1         uuid;
  v_p2         uuid;
  v_s1         int;
  v_s2         int;
  v_loser      uuid;
  v_round      text;
  v_is_team    boolean;
begin
  v_me := current_player_id();
  if v_me is null then
    raise exception '選手登録がまだのため入力できません。' using errcode = 'insufficient_privilege';
  end if;

  -- 両者が同時に入力しても二重に確定させない。対戦表の行を先に押さえてから
  -- 確定済みかどうかを見る（押さえる前に見ると、二人とも「未確定」を見て通る）。
  perform 1 from brackets where tournament_id = p_tournament_id for update;

  v_m := bracket_match(p_tournament_id, p_match_id);
  if v_m is null then
    raise exception '対象の試合が見つかりません。' using errcode = 'no_data_found';
  end if;
  if coalesce((v_m->>'confirmed')::boolean, false) then
    raise exception 'この試合は既に確定済みです。' using errcode = 'check_violation';
  end if;

  if not round_is_started(p_tournament_id, p_match_id) then
    raise exception 'この回戦はまだ開始されていません。運営の開始をお待ちください。'
      using errcode = 'check_violation';
  end if;

  v_p1 := (v_m->>'player1Id')::uuid;
  v_p2 := (v_m->>'player2Id')::uuid;
  if v_p1 is null or v_p2 is null then
    raise exception '対戦カードが確定していないため入力できません。' using errcode = 'check_violation';
  end if;

  v_my_entrant := my_entrant_id(p_tournament_id);
  if v_my_entrant is null or v_my_entrant not in (v_p1, v_p2) then
    raise exception 'この対戦の当事者ではありません。' using errcode = 'insufficient_privilege';
  end if;
  if p_winner_entrant_id not in (v_p1, v_p2) then
    raise exception '勝者は対戦カードから選んでください。' using errcode = 'check_violation';
  end if;

  if p_score !~ '^[0-9]{1,3}-[0-9]{1,3}$' then
    raise exception 'ゲームカウントの形式が正しくありません。' using errcode = 'check_violation';
  end if;
  v_s1 := split_part(p_score, '-', 1)::int;
  v_s2 := split_part(p_score, '-', 2)::int;
  if v_s1 = v_s2 then
    raise exception 'ゲームカウントが同点のため勝者を判定できません。' using errcode = 'check_violation';
  end if;
  -- スコアの左が player1 側。勝者の指定と向きが食い違っていたら受け付けない
  if (v_s1 > v_s2) <> (p_winner_entrant_id = v_p1) then
    raise exception 'ゲームカウントと勝者が食い違っています。' using errcode = 'check_violation';
  end if;

  v_loser := case when p_winner_entrant_id = v_p1 then v_p2 else v_p1 end;
  v_round := v_m->>'round';

  update brackets
     set data = apply_match_result_json(
           data, p_match_id, p_winner_entrant_id, v_loser, p_score)
   where tournament_id = p_tournament_id;

  -- 試合の記録。チーム戦はチーム列に入れる（個人の通算成績に混ぜないため）
  select match_type = '2v2' into v_is_team from tournaments where id = p_tournament_id;

  if v_is_team then
    insert into matches (id, tournament_id, winner_team_id, loser_team_id, score, round)
      values (p_match_id, p_tournament_id, p_winner_entrant_id, v_loser, p_score, v_round);
  else
    insert into matches (id, tournament_id, winner_id, loser_id, score, round)
      values (p_match_id, p_tournament_id, p_winner_entrant_id, v_loser, p_score, v_round);
  end if;
end;
$$;

revoke all on function bracket_match(uuid, uuid)       from anon, public;
revoke all on function is_match_participant(uuid, uuid) from anon, public;
revoke all on function can_use_match_chat(uuid, uuid)  from anon, public;
revoke all on function match_chat_is_open(uuid, uuid)  from anon, public;
revoke all on function my_entrant_id(uuid)             from anon, public, authenticated;
revoke all on function bracket_round_index(uuid, uuid) from anon, public;
revoke all on function round_is_started(uuid, uuid)    from anon, public;
-- 結果の報告はボット（bot_report_result）だけ。利用者には実行させない
revoke all on function report_match_result(uuid, uuid, text, uuid) from anon, public, authenticated;
revoke all on function is_owner()                      from anon, public;
revoke all on function is_tournament_admin(uuid)       from anon, public;
revoke all on function is_tournament_visible(uuid)     from anon, public;
revoke all on function is_banned()                     from anon, public;
revoke all on function player_ban_threshold()          from anon, public;
grant execute on function bracket_match(uuid, uuid)       to authenticated;
grant execute on function is_owner()                      to authenticated;
-- is_banned も anon に許可する。player_reports の select ポリシーは anon にも
-- 適用され、同じ節で is_banned を呼ぶ経路がある（上と同じ理由）。
-- 答えるのは「いまの人が停止中か」だけで、ログアウト状態なら常に偽。
grant execute on function is_banned()                     to anon, authenticated;
grant execute on function player_ban_threshold()          to anon, authenticated;
-- is_match_participant / is_tournament_admin / is_tournament_visible だけは
-- anon にも許可する。match_room_codes・match_chat_reports・大会まわりの select
-- ポリシーは anon にも適用され、その中でこれらの関数を呼ぶため、実行権限が
-- 無いとゲストの読み込み自体が42501で失敗する（行が0件になるのではなく、
-- エラーになる）。ログインしていなければ「公開済みの大会か」を答えるだけ、
-- あるいは常に偽を返すだけなので、ゲストに見えるデータは増えない。
grant execute on function is_match_participant(uuid, uuid) to anon, authenticated;
grant execute on function is_tournament_admin(uuid)        to anon, authenticated;
grant execute on function is_tournament_visible(uuid)      to anon, authenticated;
grant execute on function can_use_match_chat(uuid, uuid)  to authenticated;
grant execute on function match_chat_is_open(uuid, uuid)  to authenticated;
grant execute on function bracket_round_index(uuid, uuid) to authenticated;
grant execute on function round_is_started(uuid, uuid)    to authenticated;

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
-- 項目: name, date, entry_deadline, capacity, stream_url, best_of, final_best_of, third_place_match, ranking_opt_in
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

-- 大会をランキングから外す・戻す。いたずらの大会を外すためのもので、押せるのはサイトの
-- 持ち主だけ（大会の運営に許すと、負けた運営が自分の大会を外せてしまう）。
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

-- ---------------------------------------------------------------------------
-- Discordからの大会の運営（参加者を外す・運営を増やす・組み合わせの入れ替え）
-- ---------------------------------------------------------------------------

-- 運営が外して、再エントリーも断った選手。無いと、外してもすぐ入り直せてしまう。
create table if not exists bot_entry_blocks (
  tournament_id uuid not null references tournaments(id) on delete cascade,
  player_id     uuid not null references players(id) on delete cascade,
  blocked_by    uuid references players(id) on delete set null,
  created_at    timestamptz not null default now(),
  primary key (tournament_id, player_id)
);
alter table bot_entry_blocks enable row level security;
revoke all on bot_entry_blocks from anon, authenticated;
grant all on bot_entry_blocks to service_role;

-- 断った選手のエントリーを止める。サイトからのエントリーにも効くよう、トリガで見る。
create or replace function check_entry_block() returns trigger
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  if exists (select 1 from bot_entry_blocks
             where tournament_id = new.tournament_id and player_id = new.player_id) then
    raise exception 'この大会にはエントリーできません。運営に確認してください。'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists entries_block_trigger on tournament_entries;
create trigger entries_block_trigger
  before insert on tournament_entries
  for each row execute function check_entry_block();

-- 参加者を外す。p_block が真なら、この大会への再エントリーも断る。
-- 外したら true、もともと入っていなければ false（その場合も p_block は効く）。
-- 締め切ったあとは表が決まっているので外せない。来ない人は不戦勝にする（bot_set_result）。
create or replace function bot_remove_entry(
  p_tournament_id uuid, p_discord_id text, p_player_id uuid, p_block boolean default false
) returns boolean
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_me     uuid := bot_organizer(p_tournament_id, p_discord_id);
  v_status text;
begin
  select status into v_status from tournaments where id = p_tournament_id for update;
  if v_status is distinct from 'recruiting' then
    raise exception '参加者を外せるのは募集中だけです。来ない人の試合は不戦勝にしてください。'
      using errcode = 'check_violation';
  end if;
  if p_block then
    insert into bot_entry_blocks (tournament_id, player_id, blocked_by)
      values (p_tournament_id, p_player_id, v_me)
      on conflict do nothing;
  end if;
  delete from tournament_entries
    where tournament_id = p_tournament_id and player_id = p_player_id;
  return found;
end;
$$;

-- 再エントリーの禁止を解く。解いたら true、禁止していなければ false。
create or replace function bot_unblock_entry(
  p_tournament_id uuid, p_discord_id text, p_player_id uuid
) returns boolean
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  perform bot_organizer(p_tournament_id, p_discord_id);
  delete from bot_entry_blocks
    where tournament_id = p_tournament_id and player_id = p_player_id;
  return found;
end;
$$;

-- 大会の運営を足す。足す相手はDiscordで選ぶので、Discord IDで受け取る。
-- 足したら true、既に運営なら false。
create or replace function bot_add_organizer(
  p_tournament_id uuid, p_discord_id text, p_target_discord_id text
) returns boolean
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_target uuid;
begin
  perform bot_organizer(p_tournament_id, p_discord_id);
  select id into v_target from players
    where discord_id = p_target_discord_id and banned_at is null;
  if v_target is null then
    raise exception 'その人は運営にできません（選手登録がまだか、利用停止中です）。'
      using errcode = 'check_violation';
  end if;
  insert into tournament_organizers (tournament_id, player_id)
    values (p_tournament_id, v_target)
    on conflict do nothing;
  return found;
end;
$$;

-- 大会の運営から外す。大会を作った人は外せない（サイトと同じ）。
create or replace function bot_remove_organizer(
  p_tournament_id uuid, p_discord_id text, p_player_id uuid
) returns boolean
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  perform bot_organizer(p_tournament_id, p_discord_id);
  if exists (select 1 from tournaments
             where id = p_tournament_id and created_by = p_player_id) then
    raise exception '大会を作った人は、運営から外せません。' using errcode = 'check_violation';
  end if;
  delete from tournament_organizers
    where tournament_id = p_tournament_id and player_id = p_player_id;
  return found;
end;
$$;

-- 1回戦の組み合わせで、2人の位置を入れ替える（js/bracket.js の swapBracketEntrants と
-- 同じ内容）。試合のIDは変えない。1回戦が始まったあとはできない。
create or replace function bot_swap_entrants(
  p_tournament_id uuid, p_discord_id text, p_player_a uuid, p_player_b uuid
) returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_data   jsonb;
  v_status text;
  v_new    jsonb;
  v_m      record;
  v_winner text;
begin
  perform bot_organizer(p_tournament_id, p_discord_id);
  select data into v_data from brackets where tournament_id = p_tournament_id for update;
  select status into v_status from tournaments
    where id = p_tournament_id and match_type is distinct from '2v2';
  if v_data is null or v_status is distinct from 'running' then
    raise exception '組み合わせを変えられる大会ではありません。' using errcode = 'check_violation';
  end if;
  if exists (select 1 from tournament_rounds
             where tournament_id = p_tournament_id and started_at is not null)
     or exists (select 1 from matches where tournament_id = p_tournament_id) then
    raise exception '試合が始まっているため、組み合わせは変えられません。'
      using errcode = 'check_violation';
  end if;
  if p_player_a is not distinct from p_player_b then
    raise exception '違う2人を選んでください。' using errcode = 'check_violation';
  end if;
  if (select count(*) from jsonb_array_elements(v_data->'rounds'->0->'matches') m,
             lateral (values (m->>'player1Id'), (m->>'player2Id')) s(id)
      where s.id in (p_player_a::text, p_player_b::text)) <> 2 then
    raise exception '選んだ人が対戦表に見つかりません。' using errcode = 'no_data_found';
  end if;

  -- 1回戦は2人を入れ替え、2回戦からは枠を空にする。結果はすべて未確定に戻す
  -- （ここまでに付いているのは、相手のいない不戦勝だけ）
  select jsonb_set(v_data, '{rounds}', jsonb_agg(jsonb_set(r.j, '{matches}', (
      select jsonb_agg(m.j || '{"winnerId": null, "loserId": null, "score": null,
                 "confirmed": false, "isBye": false, "isWalkover": false}'
               || case when r.ord > 1 then '{"player1Id": null, "player2Id": null}'::jsonb
                  else (select jsonb_object_agg(k, case m.j->>k
                               when p_player_a::text then to_jsonb(p_player_b)
                               when p_player_b::text then to_jsonb(p_player_a)
                               else m.j->k end)
                        from unnest(array['player1Id', 'player2Id']) k) end
               order by m.ord)
      from jsonb_array_elements(r.j->'matches') with ordinality m(j, ord))) order by r.ord))
    into v_new
    from jsonb_array_elements(v_data->'rounds') with ordinality r(j, ord);

  -- 相手のいない人を、あらためて2回戦へ進める
  for v_m in
    select m.j, m.ord - 1 as i
    from jsonb_array_elements(v_new->'rounds'->0->'matches') with ordinality m(j, ord)
    where (m.j->>'player1Id' is null) <> (m.j->>'player2Id' is null)
  loop
    v_winner := coalesce(v_m.j->>'player1Id', v_m.j->>'player2Id');
    v_new := apply_match_result_json(v_new, (v_m.j->>'id')::uuid, v_winner::uuid, null, null);
    v_new := jsonb_set(v_new, array['rounds', '0', 'matches', v_m.i::text, 'isBye'], 'true');
  end loop;

  update brackets set data = v_new where tournament_id = p_tournament_id;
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

-- ---------------------------------------------------------------------------
-- アイコン画像の保管場所（Storage）
--
-- 誰でも見られる（公開バケット）が、書き込めるのは自分のフォルダだけ。
-- ファイルは avatars/{自分のuser_id}/{ファイル名} に置く決まりにして、
-- 先頭フォルダ名が自分のIDと一致するかどうかで他人の画像の差し替えを防ぐ。
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'avatars', 'avatars', true, 2097152,
  array['image/png', 'image/jpeg', 'image/webp', 'image/gif']
)
on conflict (id) do update set
  public = true,
  file_size_limit = 2097152,
  allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

drop policy if exists avatars_public_read on storage.objects;
create policy avatars_public_read on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'avatars');

drop policy if exists avatars_own_insert on storage.objects;
create policy avatars_own_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists avatars_own_update on storage.objects;
create policy avatars_own_update on storage.objects
  for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists avatars_own_delete on storage.objects;
create policy avatars_own_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------------------------------------------------------------------------
-- 大会・お知らせの画像の保管場所（Storage）
--
-- 誰でも見られる（公開バケット）。
--
-- 書き込めるのはサイト運営だけ。サイトで画像を上げるのはお知らせだけになった。
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'images', 'images', true, 5242880,
  array['image/png', 'image/jpeg', 'image/webp', 'image/gif']
)
on conflict (id) do update set
  public = true,
  file_size_limit = 5242880,
  allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

drop policy if exists images_public_read on storage.objects;
create policy images_public_read on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'images');

drop policy if exists images_admin_insert on storage.objects;
create policy images_admin_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'images' and is_admin());

drop policy if exists images_admin_update on storage.objects;
create policy images_admin_update on storage.objects
  for update to authenticated
  using (bucket_id = 'images' and is_admin())
  with check (bucket_id = 'images' and is_admin());

drop policy if exists images_admin_delete on storage.objects;
create policy images_admin_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'images' and is_admin());

-- ---------------------------------------------------------------------------
-- Realtime
--
-- 進行中の大会を見ている観戦者の画面へ変更をプッシュする（10秒ポーリングの置換）。
-- ---------------------------------------------------------------------------

-- Supabaseは supabase_realtime パブリケーションを既定で用意しているが、
-- 消えている環境でも下の add table が失敗しないよう先に確認しておく。
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end $$;

do $$
begin
  execute 'alter publication supabase_realtime add table matches';
exception when duplicate_object then null;
end $$;

do $$
begin
  execute 'alter publication supabase_realtime add table brackets';
exception when duplicate_object then null;
end $$;

-- 回戦の開始は選手も観戦者も待っているので、変わった瞬間に届けたい
do $$
begin
  execute 'alter publication supabase_realtime add table tournament_rounds';
exception when duplicate_object then null;
end $$;

do $$
begin
  execute 'alter publication supabase_realtime add table tournaments';
exception when duplicate_object then null;
end $$;

do $$
begin
  execute 'alter publication supabase_realtime add table tournament_entries';
exception when duplicate_object then null;
end $$;

do $$
begin
  execute 'alter publication supabase_realtime add table tournament_teams';
exception when duplicate_object then null;
end $$;

do $$
begin
  execute 'alter publication supabase_realtime add table players';
exception when duplicate_object then null;
end $$;

do $$
begin
  execute 'alter publication supabase_realtime add table published_rankings';
exception when duplicate_object then null;
end $$;

do $$
begin
  execute 'alter publication supabase_realtime add table announcements';
exception when duplicate_object then null;
end $$;

-- 大会ごとの運営。指名された人の画面に、開き直さずに操作ボタンを出したい。
do $$
begin
  execute 'alter publication supabase_realtime add table tournament_organizers';
exception when duplicate_object then null;
end $$;

-- 相手が入れたコードを待っている場面で使うものなので、届いた瞬間に出したい。
-- Realtimeの配信にもRLSが効くため、当事者と運営以外には流れない。
do $$
begin
  execute 'alter publication supabase_realtime add table match_room_codes';
exception when duplicate_object then null;
end $$;

-- match_chat_messages・match_chat_reports・player_reports は意図的に入れていない。
--
-- 既存の購読は「どれかのテーブルが変わったら全データを取り直す」作りなので、
-- チャット1通ごとに全員が全件取得することになる。加えて、当事者にしか見せない
-- データをブロードキャストに載せると、購読側のRLS適用の設定ミスがそのまま漏洩になる。
-- チャットは画面を開いている間だけ、RLSを通る普通のSELECTで取りに行く
-- （js/matchChat.js）。
--
-- player_reports も同じ理由で外してある。通報が届いた瞬間に運営の画面へ出す必要は
-- 無く（見て判断するもので、待っているものではない）、載せれば通報の中身が
-- ブロードキャストに乗る。運営の画面は読み込みのたびに取り直せば足りる。
-- 停止したことは players が流れるので、その場で全員の画面に反映される。
