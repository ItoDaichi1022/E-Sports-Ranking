# Discordボット

大会の操作をDiscordで受け付け、Supabaseに書き込むボット。サイトとは別の
Cloudflare Worker として動く。考え方は [doc/design.md](../doc/design.md) の
「Discordボットの書き込み口」を参照。

```
src/index.js     入口。署名の確認と、準備用のページ（/setup）
src/handlers.js  ボタン・入力欄・コマンドの処理
src/discord.js   Discordとのやりとり（署名・API・画面の部品）
src/db.js        Supabaseとのやりとり（書き込みは bot_ 関数だけ）
src/dates.js     「1/15 21:00」の読み取り（日本時間）
```

## はじめての準備

鍵は2つ。**どちらもパスワードと同じ**なので、チャットやファイルには貼らず、Cloudflareの画面にだけ入れる。

### 1. Discordでボットを作る

1. https://discord.com/developers/applications を開き、**New Application** で作る（名前は例: IgniteArena）
2. 左の **Installation** → **Install Link** を **None** にして保存
3. 左の **Bot** → **Public Bot** をオフにして保存
4. 同じ画面の **Reset Token** を押し、出てきた文字列（トークン）をコピーする。1度しか表示されない

### 2. Cloudflareにボットの置き場を作る

先に、このフォルダを GitHub に push しておく。

1. https://dash.cloudflare.com → **Compute (Workers & Pages)** → **Create** → **Import a repository** で、サイトと同じリポジトリを選ぶ
2. **Project name** を `ignite-arena-bot` にする（`wrangler.jsonc` の `name` と同じでないと失敗する）
3. **Root directory**（詳細設定の中）を `bot` にする。**忘れるとサイトのほうが公開される**
4. ビルドコマンドは空、デプロイコマンドは `npx wrangler deploy` のまま **Deploy**

### 3. 鍵を入れる

できた `ignite-arena-bot` の **Settings** → **Variables and Secrets** → **Add** で、種類を **Secret** にして2つ足す。

| 名前 | 値 |
|---|---|
| `DISCORD_BOT_TOKEN` | 1でコピーしたトークン |
| `SUPABASE_SECRET_KEY` | Supabaseの **Project Settings** → **API Keys** → **Secret keys** の `sb_secret_` で始まる鍵 |

### 4. つなぐ

1. `ignite-arena-bot` のURL（`https://ignite-arena-bot.….workers.dev`）の末尾に `/setup` を付けて開く
2. 「準備ができました」と出たら、**ボットをサーバーに入れる** を押してサーバーを選ぶ
3. Discordで、ボタンを置きたいチャンネルに `/パネル` と打つ（「サーバー管理」の権限がある人だけ）

コマンドを増やしたときは、公開したあとにもう一度 `/setup` を開く。

## 止め方

- **すぐ止める**：Discordのサーバー設定 → 連携サービス → ボットを外す
- **鍵がもれたかもしれない**：Discordの **Reset Token** と、Supabaseの鍵の作り直しをして、3の値を入れ替える

どちらをしても、サイトとこれまでの記録はそのまま残る。

## 今できること

- 大会の作成（専用チャンネルとエントリーの投稿つき）と中止
- 選手登録、エントリー、取り消し、名前の変更

締切後の対戦表作り・開始の案内・結果の申告などは、まだ無い（DB側の関数は用意済み）。
