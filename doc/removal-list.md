# サイトの操作をボットへ移したあとの片づけ

大会の作成・エントリー・進行・結果の入力はDiscordのボット（`bot/`）へ移した。
**画面とコードは片づけ済み**（作成と編集のフォーム、エントリーのボタン、回戦の開始、
組み合わせの入れ替え、結果の入力と確定、対戦チャット、運営への報告、運営の指名）。

DBの許可は `supabase/migration-031.sql` で閉じる。関数と過去の記録は消さずに残してある。

## 消してはいけないもの

- `js/bracket.js` の `createBracket`、`js/ranking.js`、`js/state.js` は、ボットが使う。
- `round_is_started`（DB）は `bot_open_match` が、`apply_match_result_json`（DB）は
  ボットの結果報告が使う。
- `tournament_entries` と `matches` のテーブルは、ボットの書き込み先。
- 利用停止（BAN）と通報（`player_reports`・`tournament_reports`）、お知らせ、
  大会をサイト運営が消す操作（`tournaments` のDELETE）、配信用スコアボードは、サイトに残す。

## 残っているもの（害は無いので、消すかどうかは別に決める）

- 使われなくなった関数: `enter_tournament_as_team`・`cancel_team_entry`・
  `report_match_result`・`my_entrant_id`・`match_chat_is_open`
- 過去の記録: `match_chat_messages`・`match_chat_reports`・`match_room_codes`
- 大会まわりの表の、書き込み用のRLSポリシー（許可が無いので効いていない）
