# セットアップ手順

Supabaseプロジェクトの作成とOAuthの登録は、あなたのアカウントでの操作が必要です。
上から順に進めれば動く状態になります。所要時間は30分程度、費用はかかりません。

公開URLはこの手順の中で何度も使います。Cloudflare Pagesで配信するので、URLは

```
https://（自分で決めたプロジェクト名）.pages.dev/
```

の形になります（アカウント名は入りません）。プロジェクト名は手順5で決めるので、
先にサイトを公開してURLを確定させてから、手順4-2でSupabaseに登録すると迷いません。

> このリポジトリ内でGitHub PagesのURL（`itodaichi1022.github.io/...`）を使っているのは
> この説明文だけです。コードはログイン後の戻り先を「今アクセスしているURL」から自動で
> 組み立てる（[`js/supabaseClient.js`](../js/supabaseClient.js) の `redirectUrl`）ため、
> 配信先を変えてもコードの書き換えは不要です。

---

## 1. Supabaseプロジェクトを作る

1. https://supabase.com にGitHubアカウントでサインイン
2. 「New project」を押す
3. 入力する項目
   - **Name**: 何でもよい（例 `esports-ranking`）
   - **Database Password**: 自動生成されたものをパスワードマネージャに保存する。日常の操作では使わないが、紛失すると再発行が面倒
   - **Region**: `Northeast Asia (Tokyo)`
   - **Plan**: Free
4. 作成完了まで1〜2分待つ

> **無料プランの注意**：1週間まったくアクセスが無いとプロジェクトが一時停止します。
> ダッシュボードから即座に再開できますが、その間サイトはデータを読めません。
> 週に1度でも誰かが閲覧していれば起きません。

## 2. テーブルを作る

1. 左メニューの **SQL Editor** → 「New query」
2. このリポジトリの [`supabase/schema.sql`](schema.sql) の中身を全部貼り付ける
3. 「Run」を押す。`Success. No rows returned` と出れば成功

何度実行しても同じ結果になるよう書いてあるので、後からやり直しても問題ありません。

## 3. 接続先をコードに書く

1. 左メニューの **Project Settings** → **API**
2. 次の2つをコピーする
   - **Project URL**（`https://xxxxxxxx.supabase.co`）
   - **Project API keys** の **anon public**（`publishable` と表示されている場合はそちら）
3. [`js/supabaseClient.js`](../js/supabaseClient.js) の先頭2行を書き換える

```js
export const SUPABASE_URL = 'https://xxxxxxxx.supabase.co';
export const SUPABASE_ANON_KEY = 'eyJhbGci...';
```

このキーは**公開して問題ありません**。ブラウザに配信される前提の値で、実際の防御は
データベース側の行レベルセキュリティ（RLS）が行います。リポジトリにコミットしてください。

> `service_role` キーは絶対にここに書かないでください。そちらはRLSを迂回する管理用の鍵です。

## 4. ログイン方法を設定する

左メニューの **Authentication** → **Sign In / Providers** で設定します。

ログインは**Discordのみ**です。Google・Email など、ほかのプロバイダは無効にしておいてください
（選手をDiscordのIDで見分けるので、別の手段で入ると同じ人が二重に登録されます）。

### 4-1. Discord

1. https://discord.com/developers/applications で「New Application」
2. 左メニュー **OAuth2** → **Redirects** にSupabaseのコールバックURLを追加

   ```
   https://xxxxxxxx.supabase.co/auth/v1/callback
   ```

3. **Client ID** と **Client Secret**（Reset Secret で発行）を、Supabaseの Providers → Discord に貼って有効化

### 4-2. 戻り先URLを登録する

**Authentication** → **URL Configuration**

- **Site URL**: `https://（自分のプロジェクト名）.pages.dev/`
- **Redirect URLs**: 上と同じものを追加。ローカルで動作確認するなら `http://localhost:8000/` も追加しておく

ここを設定しないと、ログイン後に元のサイトへ戻れません。

> このURLは次の手順5でCloudflareがサイトをデプロイしたときに確定します。
> 先に手順5を済ませて実際のURLをコピーしてから、ここに貼るのが確実です。
> あとで独自ドメインを当てたら、そのURLもここに追加してください（複数登録できます）。

## 5. Cloudflare Pagesで公開する

アカウント名がURLに出ないよう、GitHub PagesではなくCloudflare Pagesで配信します。
URLは `https://好きな名前.pages.dev/` になり、`git push` で自動デプロイされる点は同じです。

1. https://dash.cloudflare.com にサインアップ（無料。メールアドレスだけで作れる）
2. 左メニュー **Compute (Workers & Pages)** → **Create** → **Import a repository**
   （＝Gitと連携する方式）
3. GitHubアカウントを連携し、このリポジトリ（`E-Sports-Ranking`）を選ぶ
4. 設定はほぼ既定のままでよい。ポイントは2つだけ
   - **Project name**: ここで入れた名前がURLになる（例 `esports-ranking` →
     `https://esports-ranking.pages.dev/`）。アカウント名は入らない
   - **Production branch**: `main`
   - ビルドコマンド・出力ディレクトリは触らなくてよい。配信対象とアップロード除外は
     リポジトリ直下の [`wrangler.jsonc`](../wrangler.jsonc) と
     [`.assetsignore`](../.assetsignore) に書いてあり、Cloudflareがそれを読む
5. **Deploy** を押す。1〜2分で `https://プロジェクト名.pages.dev/` に公開される
6. 公開されたURLをコピーし、**手順4-2に戻ってSupabaseのSite URL / Redirect URLsへ登録する**

以後は `main` に `git push` するたびに自動でデプロイされます。

> **なぜ設定ファイルが要るのか**：CloudflareのGit連携は内部で `wrangler deploy` を実行し、
> リポジトリ直下を丸ごとアップロードしようとします。素のままだとビルド環境が生成する
> `node_modules`（100MB超のバイナリを含む）まで巻き込み、1ファイル25MiBの上限で失敗します。
> `.assetsignore` で `node_modules` などを除外し、`wrangler.jsonc` で配信対象を固定することで、
> 実際にサイトが使う `index.html` / `css/` / `js/` だけが上がるようにしています。

> **独自ドメインを当てる場合**（任意）：プロジェクトの **Custom domains** タブから
> 追加できます。サブドメインすら見せたくない場合の選択肢です。当てたら、そのURLも
> 手順4-2のRedirect URLsに追加してください。

> **GitHub Pagesを既に有効にしていた場合**：混乱を避けるため、リポジトリの
> Settings → Pages で Source を `None` にして無効化しておくとよいです（必須ではありません）。

## 6. 自分をサイトの持ち主にする

持ち主だけは手動で設定します（サイト上には、まだ誰もいないため）。

1. 公開したサイトを開き、**ログイン**して**選手登録**を済ませる（表示名を入れるだけ）
2. Supabaseの **Table Editor** → `players` テーブルを開く
3. 自分の行を探し、`role` を `player` から `owner` に書き換えて保存
4. サイトを再読み込みすると、順位発表の画面（#reveal）への入口が現れる

権限は3段です。

| ロール | できること |
|---|---|
| `owner` | サイトの持ち主。1人だけ。順位発表の画面と、大会をランキングから外す操作 |
| `admin` | サイト全体の運営。すべての大会を触れる。お知らせ・選手の削除/統合 |
| `player` | 一般の選手。**大会は誰でも作れる**（作った大会の運営になる） |

**大会を開くだけなら権限は要りません。** 大会はサイトではなくDiscordで作ります
（ボットの準備は [bot/README.md](../bot/README.md)）。「大会を作る」は誰でも押せて、
作った人はその大会の運営になり、他の大会には手を出せません。
当日いっしょに進行する人は、Discordの運営メニューから指名します。

サイト全体の運営（`admin`）を増やしたいときは、上と同じ手順で `admin` に
書き換えるか、`admin_set_player_role` を使ってください。

## 7. 既に構築済みの場合：差分を適用する

既に `schema.sql` を実行してあるプロジェクトには、あとから入った変更だけを当てます。
**新しくプロジェクトを作る場合は不要です**（`schema.sql` に取り込み済み）。

**SQL Editor** → 「New query」に、下の順で1つずつ貼り付けて「Run」します。
どれも何度実行しても同じ結果になるので、当てたか分からないものは実行して構いません。

| ファイル | 内容 |
|---|---|
| [`migration-002.sql`](migration-002.sql) | 定員チェックの作り直し ＋ アイコン画像（`players.avatar_url` と `avatars` バケット） |
| [`migration-003.sql`](migration-003.sql) | ホーム画面のお知らせ（`announcements` テーブル） |
| [`migration-004.sql`](migration-004.sql) | 大会・お知らせの画像（`image_url` 列と `images` バケット） |
| [`migration-005.sql`](migration-005.sql) | 確定した成績の保存（`tournament_entries.placement`） |
| [`migration-006.sql`](migration-006.sql) | 大会の対戦方法（`tournaments.match_type`）＝ランキング反映の条件 |
| [`migration-007.sql`](migration-007.sql) | 2v2（チーム戦）対応（`tournament_teams` テーブルとチームでのエントリー） |
| [`migration-008.sql`](migration-008.sql) | 対戦カードごとのチャット（`match_chat_messages` テーブル） |
| [`migration-009.sql`](migration-009.sql) | チャットからの運営への報告（`match_chat_reports` テーブル） |
| [`migration-010.sql`](migration-010.sql) | 選手によるゲームカウントの入力（`match_result_reports` テーブル。018 で撤廃） |
| [`migration-011.sql`](migration-011.sql) | 回戦ごとの開始と配信台（`tournament_rounds` テーブル。020 で配信台の必須を撤廃） |
| [`migration-012.sql`](migration-012.sql) | 対戦カードごとのルームコード（`match_room_codes` テーブル） |
| [`migration-013.sql`](migration-013.sql) | ゲスト閲覧が42501で失敗する不具合の修正（`is_match_participant` の実行権限） |
| [`migration-014.sql`](migration-014.sql) | ランキング公開の集計期間をカレンダーの開始日・終了日で選べるようにする（`published_rankings.period_start` / `period_end`） |
| [`migration-015.sql`](migration-015.sql) | 大会の配信元URL（`tournaments.stream_url`） |
| [`migration-016.sql`](migration-016.sql) | 三位決定戦を行うか（`tournaments.third_place_match`） |
| [`migration-017.sql`](migration-017.sql) | ランキングに反映させるかを運営が選べるようにする（`tournaments.ranking_opt_in`） |
| [`migration-018.sql`](migration-018.sql) | ゲームカウントの「相手の承認」を撤廃（`match_result_reports` テーブルの削除） |
| [`migration-019.sql`](migration-019.sql) | 大会を誰でも作れるようにし、権限を大会ごとに持たせる（`tournament_organizers` テーブル＋`owner` ロール） |
| [`migration-020.sql`](migration-020.sql) | 配信台が未定でも回戦を開始できるようにする（`rounds_stream_before_start` 制約の削除） |
| [`migration-021.sql`](migration-021.sql) | エントリーの締切時刻（`tournaments.entry_deadline`。表示だけで、自動では締め切らない） |
| [`migration-022.sql`](migration-022.sql) | 準備中（`draft`）の大会を運営以外には返さないようにする（`is_tournament_visible` と閲覧ポリシー） |
| [`migration-023.sql`](migration-023.sql) | 選手ページからの通報と、アカウントの利用停止（`player_reports` テーブル＋`players.banned_at`。停止は自動では起きず、運営が押して決める） |
| [`migration-024.sql`](migration-024.sql) | 選手検索をDB側で行うための列と索引（`players.search_text`） |
| [`migration-025.sql`](migration-025.sql) | 大会への通報（`tournament_reports` テーブル） |
| [`migration-026.sql`](migration-026.sql) | 大会の開催日に時刻を持たせる（`tournaments.date` を日時に変更） |
| [`migration-027.sql`](migration-027.sql) | 選手の Discord ID（`players.discord_id`。非公開）と、Discordログイン時の自動のつなぎ込み。三位決定戦に敗者が進まない不具合の修正。**先にサイトのコードを公開してから実行する** |
| [`migration-028.sql`](migration-028.sql) | Discordボットの土台（`tournaments.best_of`・`final_best_of`、ボット専用の表3つと `bot_` で始まる関数）。サイトの動きは変わらない |
| [`migration-029.sql`](migration-029.sql) | 大会の操作をDiscordへ移す準備（大会の作成・編集・中止、結果の修正・確定、チャンネルの片づけの `bot_` 関数と、`tournaments.finished_at`）。**028 のあとに実行する**。サイトの動きは変わらない |
| [`migration-030.sql`](migration-030.sql) | ボット専用の操作の追加（参加者を外す、運営を増やす、組み合わせの入れ替え）。**029 のあとに実行する**。サイトの動きは変わらない |
| [`migration-031.sql`](migration-031.sql) | サイトから使わなくなった書き込みの許可を閉じる（大会・エントリー・結果・チャットなど）。データは消えない。**操作画面を外したサイト（v217）を公開してから実行する** |
| [`migration-032.sql`](migration-032.sql) | 試合の本数と決勝の本数を、大会ごとに選べるようにする（ボット専用の関数3つの差し替え）。**ボットの新しい版を公開する前に実行する**。前の版のボットもそのまま動くので、取り消しは不要 |
| [`migration-033.sql`](migration-033.sql) | 大会をランキングから外す・戻す操作（`set_tournament_ranked`。持ち主だけ）。サイトの公開と前後してもよい。実行するまでは、そのボタンだけが使えない。取り消しは不要 |
| [`migration-034.sql`](migration-034.sql) | 選手名のふりがな（`players.reading`）と、登録・改名の `bot_` 関数の差し替え。**サイトとボットの新しい版を公開する前に実行する**。前の版もそのまま動くので、取り消しは不要 |

031 を取り消すとき（許可を元に戻すだけで、データには触りません）:

```sql
-- 031を戻す
begin;
grant insert, update, delete on tournaments, tournament_teams, tournament_entries, brackets,
  matches, tournament_rounds, match_room_codes to authenticated;
grant insert, delete on tournament_organizers, match_chat_messages to authenticated;
grant insert on match_chat_reports to authenticated;
grant update (resolved_at, resolved_by) on match_chat_reports to authenticated;
grant execute on function enter_tournament_as_team(uuid, text, uuid[]), cancel_team_entry(uuid),
  report_match_result(uuid, uuid, text, uuid), my_entrant_id(uuid) to authenticated;
drop policy if exists tournaments_delete on tournaments;
create policy tournaments_delete on tournaments
  for delete to authenticated using (is_tournament_admin(id));
drop policy if exists images_admin_insert on storage.objects;
create policy images_admin_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'images' and current_player_id() is not null);
commit;
notify pgrst, 'reload schema';
```

030 を取り消すとき（ボットを動かす前なら、消えて困るデータはありません）:

```sql
-- 030を戻す
begin;
drop function if exists
  bot_remove_entry(uuid, text, uuid, boolean), bot_unblock_entry(uuid, text, uuid),
  bot_add_organizer(uuid, text, text), bot_remove_organizer(uuid, text, uuid),
  bot_swap_entrants(uuid, text, uuid, uuid);
drop trigger if exists entries_block_trigger on tournament_entries;
drop function if exists check_entry_block();
drop table if exists bot_entry_blocks;
commit;
notify pgrst, 'reload schema';
```

029 を取り消すとき（**先に 030 を取り消してから**。ボットを動かす前なら、消えて困るデータはありません）:

```sql
-- 029を戻す
begin;
drop function if exists
  bot_create_tournament(text, jsonb), bot_open_tournament(uuid, text, text, text),
  bot_update_tournament(uuid, text, jsonb), bot_delete_tournament(uuid, text),
  bot_set_result(uuid, uuid, text, uuid, int, boolean), bot_finish_tournament(uuid, text),
  bot_due_channel_deletions(), bot_channel_deleted(uuid), bot_save_placements(uuid),
  bot_clear_match_json(jsonb, text), bot_check_open_limit(uuid),
  bot_apply_settings(tournaments, jsonb);
drop trigger if exists tournaments_finished_at_trigger on tournaments;
drop function if exists touch_tournament_finished_at();
alter table tournaments drop column if exists finished_at;
commit;
notify pgrst, 'reload schema';
```

028 を取り消すとき（**先に 030・029 を取り消してから**。ボットを動かす前なら、消えて困るデータはありません）:

```sql
-- 028を戻す
begin;
do $$
declare f regprocedure;
begin
  for f in select oid::regprocedure from pg_proc
           where pronamespace = 'public'::regnamespace and proname like 'bot\_%' loop
    execute format('drop function %s', f);
  end loop;
end $$;
drop table if exists walkover_requests, bot_notices, discord_tournaments;
alter table tournaments drop column if exists best_of, drop column if exists final_best_of;
commit;
notify pgrst, 'reload schema';
```

029 以降を当てたあとに 028 を実行し直すと、028 の確認欄のうち「関数がそろっている」だけ
`false` になります（029 で関数が増えたためで、異常ではありません）。

補足:

- **002 の定員チェック** — 定員ちょうどまで埋まった大会が締め切れなくなる不具合と、
  まとめて登録したときに定員が素通りする不具合の修正です。
- **002 の `avatars` バケット** — 「誰でも閲覧可・書き込みは自分のフォルダのみ」。画像は
  `avatars/{自分のユーザーID}/...` に保存され、他人のアイコンは差し替えられません。
- **004 の `images` バケット** — 閲覧は誰でも、アップロードは選手登録を済ませた人（019 以降。それ以前は運営だけ）。差し替え・削除は運営だけです。
- **005 の `placement`** — 優勝・準優勝・ベストNを、結果を確定した時点でエントリー行に
  書き込みます。これが無いと、選手ページを開くだけで全大会の対戦表を読むことになり、
  無料枠の転送量をいちばん食っていました。既存の確定済み大会は実行時に埋め戻されます。
- **006 の `match_type`** — チーム戦をランキングのスコアに入れないための列です。
  Discordで開く大会は必ず `1v1` になります。
- **017 の `ranking_opt_in`** — ランキングから外した大会だけ偽になる列です。既定は真。
  033 からは、変えられるのはサイトの持ち主だけです（大会ページの歯車から）。
- **007 の 2v2 対応** — チーム戦ではブラケットの枠に入るのがチームになるため、
  `tournament_teams` テーブルと、チーム単位でエントリーするRPCを追加します。
  `matches` の選手列を `null` 許容にし、チーム用の列を足します（どちらか一方だけが
  入ることを制約で保証）。既存の大会は `team_id` が `null` のままなので挙動は変わりません。
  定員の数え方も「チーム大会ならチーム数」に変わります。
- **008 の対戦カードチャット** — このテーブルだけは**ゲスト（anon）に権限を与えません**。
  読み書きできるのは その試合の当事者と運営だけで、判定はブラケットのJSONを読む関数
  （`can_use_match_chat`）が行います。Realtimeのパブリケーションにも意図的に入れて
  いません（理由は `doc/design.md`）。
- **009 の報告** — チャットからの報告を受け、未対応のものがある大会に運営だけ見える印を
  出します。報告は**誰にも削除させません**（`delete` のGRANTを与えていない）。
  中身も書き換えられず、更新できるのは「対応済みにする」の2列だけです。
  008 の `can_use_match_chat` を使うので、**必ず 008 のあとに実行**してください。
- **010 の選手入力** — 選手が自分の対戦のゲームカウントを入れられるようにします。
  **選手に `brackets` への書き込み権限は与えません**。確定の処理は `security definer`
  の関数の中だけで行われ、「その1試合の結果を入れて勝者を次の枠へ送る」
  以外のことはできません。008 の `bracket_match` を使うので、**008 のあとに実行**してください。
  （010 の時点では「片方が報告 → 相手が承認」で確定する形でしたが、018 で承認を
  撤廃しました。下の 018 を参照。）
- **011 の回戦の開始** — 運営が回戦を開始するまで、選手はゲームカウントを
  入力できなくなります。010 の関数を条件付きで置き換えるので、
  **必ず 010 のあとに実行**してください。
  （011 の時点では配信台を決めないと開始できませんでしたが、020 で任意にしました。
  下の 020 を参照。）
- **018 の承認の撤廃** — ゲームカウントは、当事者のどちらが入力しても**その場で確定**
  するようになります。承認の関数（`approve_match_result`）と承認待ちのテーブル
  （`match_result_reports`）は削除されます。**適用した時点で承認待ちだった報告は
  一緒に消える**ので、その試合はどちらかに入力し直してもらってください
  （対戦表にはまだ反映されていない値なので、消えて困るものはありません）。
- **019 の権限モデル** — 大会を**誰でも作れる**ようになり、権限が3段になります。

  | ロール | できること |
  |---|---|
  | `owner` | サイトの持ち主。1人だけ。順位発表の画面と、大会をランキングから外す操作（#reveal） |
  | `admin` | サイト全体の運営。これまでどおり全大会を触れる。お知らせ・選手の削除/統合 |
  | `player` | 一般の選手。大会を作れて、作った大会（と運営に指名された大会）だけ触れる |

  **実行する前に、スクリプト冒頭の `OWNER_EMAIL` を自分のログイン用メールアドレスに
  書き換えてください。** 合致する選手が居なければ持ち主が決まらず、ランキングを
  誰も保存できなくなります（あとから
  `update players set role = 'owner' where id = '...';` としても構いません）。

  既存の大会の運営には `owner` だけを入れます。これまで `admin` だった人は
  ロールのまま全大会を触れるので、この時点で誰かが操作できなくなることはありません。
- **020 の配信台** — 配信台（配信に乗せる試合）が未定でも回戦を開始できるようになります。
  配信を伴わない大会では決める配信台がそもそも無く、011 の制約のせいで回戦を
  開始できない＝選手がゲームカウントを入力できない状態になっていました。
  開始できるのが運営だけである点も、開始するまで選手が入力できない点も変わりません。
  既に決めてある配信台はそのまま残ります。

## 8. 後始末

GitHubをデータベース代わりに使う仕組みは廃止されました。

- `.env` に置いていた GitHub パーソナルアクセストークンを、GitHubの
  Settings → Developer settings → Personal access tokens から**失効させる**
- 運営者に共有していた書き込みトークンも同様に無効になる旨を伝える。
  以後はそれぞれのアカウントでログインしてもらう

---

## ローカルでの動作確認

静的ファイルを配るだけなので、手元にある静的サーバーで構いません。

```bash
npx --yes serve .            # Node があるとき
python -m http.server 8000   # Python があるとき
```

`http://localhost:8000/`（`serve` は表示されたポート）を開きます。OAuthを試す場合は、
手順4-2のRedirect URLsに同じURLを追加しておいてください。

## うまくいかないとき

| 症状 | 原因と対処 |
|---|---|
| 「Supabaseの接続先が未設定です」 | 手順3が済んでいない。`js/supabaseClient.js` を確認 |
| ログイン後に真っ白なページへ飛ぶ | 手順4-2のRedirect URLsに、公開URL（`https://…​.pages.dev/`）が入っていない。デプロイ後にURLが確定するので、手順5の後に登録したか確認 |
| Cloudflareで404になる／ページが出ない | 手順5でBuild output directoryが `/`（ルート）になっているか確認。ビルドコマンドは空欄でよい |
| サイトに大会を作るボタンが無い | 仕様。大会を作るのも進めるのもDiscordで行う（[bot/README.md](../bot/README.md)） |
| 他人の大会の運営メニューが使えない | 仕様。その大会の運営に指名されるか、roleが`admin`／`owner`である必要がある |
| 順位発表の画面が開けない | 手順6のroleが`owner`になっていない。書き換え後は再読み込みが必要 |
| 「〜の権限がありません」 | RLSが正しく効いている状態。運営操作なら手順6を、本人の編集なら別アカウントでログインしていないか確認 |
| データが一切読めない | プロジェクトが一時停止しているかもしれない。Supabaseダッシュボードを開くと再開する |
