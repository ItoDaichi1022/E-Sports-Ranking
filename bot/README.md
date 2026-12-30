# Discordボット

大会の操作をDiscordで受け付け、Supabaseに書き込むボット。サイトとは別の
Cloudflare Worker として動く。考え方は [doc/design.md](../doc/design.md) の
「Discordボットの書き込み口」を参照。

```
src/index.js     入口。署名の確認、準備用のページ（/setup）、1分ごとの定期処理
src/handlers.js  ボタン・入力欄・コマンドの処理（選手の操作と、大会の作成）
src/organizer.js 運営メニュー
src/settings.js  大会の設定の入力欄
src/progress.js  時刻と結果に合わせて大会を進める（締切・案内・催促・結果発表）
src/questions.js ルールの質問にAIが答える（/質問）
src/cleanup.js   使い終わったチャンネルの片づけ
src/messages.js  チャンネルに出す投稿の文面
src/bracket.js   対戦表の組み立て（サイトの js/ を使う）と読み取り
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
2. **Project name** を `wrangler.jsonc` の `name` と同じにする（いまは `ignte-arena-bot`）
3. **Root directory**（詳細設定の中。**Path** と出ることもある）を `bot` にする。見当たらなければ、
   作ったあとに **Settings** → **Build** で直し、公開をやり直す。**忘れるとサイトのほうが公開される**
4. ビルドコマンドは空、デプロイコマンドは `npx wrangler deploy` のまま **Deploy**

### 3. 鍵を入れる

できた `ignte-arena-bot` の **Settings** → **Variables and Secrets** → **Add** で、種類を **Secret** にして2つ足す
（**Build** の中にある似た欄ではない。種類が Text だと、公開し直したときに消える）。

| 名前 | 値 |
|---|---|
| `DISCORD_BOT_TOKEN` | 1でコピーしたトークン |
| `SUPABASE_SECRET_KEY` | Supabaseの **Project Settings** → **API Keys** → **Secret keys** の `sb_secret_` で始まる鍵 |

### 4. つなぐ

1. https://ignte-arena-bot.tomokkugyu.workers.dev/setup を開く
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

- 締切になったら対戦表を自動で作る（2人未満なら運営に知らせる）
- 開始の30分前に参加者全員へ案内
- 開始時刻と、前の回戦が終わったときに、運営へ「次を始められます」と案内。運営が配信する試合を
  選ぶと、その回戦の選手全員に案内が届く
- 勝った人による結果の報告、「結果が違う」の連絡、不戦勝の申請と運営の返事
- 催促（開始の20分後に選手、30分後に運営）
- 全試合が終わったら、運営の確定で結果発表

- 運営メニュー: 大会の編集（3位決定戦・ランキングに入れるかも）、参加者を外す、運営の追加と解除、
  1回戦が始まるまでの組み合わせの入れ替え、結果の入力と修正、中止
- 終わって7日たった大会のチャンネルを消す。サイト側で消された大会のチャンネルも、ボットが
  作ったもの（トピックに大会のURLがある）だけを消す

- `/質問`: AIがルール用チャンネルを読んで、全員に見える形で答える。答えられないときは、
  大会のチャンネルなら運営を呼ぶ

## ルールの質問（/質問）

- **ルール用チャンネル**は、名前に「ルール」か「rule」が入ったチャンネル。2つ以上あるときは、だれでも
  見られて名前の短いものを1つだけ読む。**書き込めるのは運営だけにする**（書いてあることをAIが信じるため）
- 読むのは新しい投稿100件・2万文字まで。**画像の中の文字は読めない**
- 根拠の一文がルールに本当にあるときだけ答える。無ければ運営を呼ぶ。それでも読み違えることはある
- AIはCloudflare Workers AI の無料枠（1日10,000ニューロン。朝9時に戻る）。使い切ると、その日は運営を呼ぶ。
  Workersの無料プランなら料金はかからない（**有料プランに変えると、超えたぶんに料金がかかる**）
- 投稿の本文を読む許可（Message Content Intent）が要る。`/setup` を開くと自動でオンになる
