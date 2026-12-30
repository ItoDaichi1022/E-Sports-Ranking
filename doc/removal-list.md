# サイトの操作をボットへ移したあとの片づけ

大会の作成・エントリー・進行・結果の入力はDiscordのボット（`bot/`）へ移した。
**画面とコードは片づけ済み**（作成と編集のフォーム、エントリーのボタン、回戦の開始、
組み合わせの入れ替え、結果の入力と確定、対戦チャット、運営への報告、運営の指名）。

残っているのは、サイトから呼ばなくなったDBの許可と関数。

## 消してはいけないもの

- `js/bracket.js` の `createBracket`、`js/ranking.js`、`js/state.js` は、ボットが使う。
- `round_is_started`（DB）は `bot_open_match` が、`apply_match_result_json`（DB）は
  ボットの結果報告が使う。
- `tournament_entries` と `matches` のテーブルは、ボットの書き込み先。
- 利用停止（BAN）と通報（`player_reports`・`tournament_reports`）、お知らせ、
  大会をサイト運営が消す操作（`tournaments` のDELETE）、配信用スコアボードは、サイトに残す。

## 閉じるもの（SQLはまだ書いていない）

| 種類 | 対象 |
|---|---|
| エントリー | RLSの `entries_insert`・`entries_delete`、関数 `enter_tournament_as_team`・`cancel_team_entry` |
| 結果の入力 | 関数 `report_match_result`・`my_entrant_id` |
| 大会の運営の操作 | `tournaments`・`brackets`・`matches`・`tournament_rounds`・`tournament_organizers` に、ログインした人が直接書き込む許可（大会の削除を除く） |
| 対戦チャット | `match_chat_messages` へ書き込む許可 |
| 運営への報告 | `match_chat_reports` へ書き込む許可 |

閉じる前に、ほかの関数・RLSから使われていないかを `supabase/schema.sql` で確かめること。
過去のチャットと報告の記録そのものを消すかどうかは別に決める。
