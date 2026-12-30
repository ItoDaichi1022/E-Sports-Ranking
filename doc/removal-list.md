# ボットが動いたあとに消すもの

エントリー・結果の入力・運営への報告は、いずれDiscordのボットに移す。
**ボットが本番で動くまでは消さないこと**（先に消すと大会を開けなくなる）。

行番号はすぐずれるので、関数名やIDで書いてある。

## 消してはいけないもの

- 配信用スコアボードの入口（`js/matchChat.js` の `scoreboardRow`）。対戦画面の中にあるので、
  画面ごと消すと一緒に消える。
- `js/entries.js` の `renderRecruitPage` と締切の表示は、大会を見るための機能。
- `js/bracket.js` の `createBracket` と `js/entries.js` の `seedEntrants` は、ボットが使う。
- 利用停止（BAN）と通報の画面、通報された大会をサイト運営が消す操作。
- `apply_match_result_json`（DB）は、ボット用の結果報告の関数からも使う見込み。
- `tournament_entries` と `matches` のテーブルは、ボットの書き込み先なので残す。

## 1. サイトからのエントリー

| 場所 | 消すもの |
|---|---|
| `js/entries.js` | `soloEntryButton`、`partnerPicker`、`teamEntryForm`、`teamEntryControls`、`entryControls`、`renderEntryCta`、`trackEntryCtaHeight` |
| `js/db.js` | `enterTournament`、`cancelEntry`、`enterTournamentAsTeam`、`cancelTeamEntry` |
| `js/app.js` | `renderEntryCta` の呼び出し（大会ページの描画） |
| `index.html` | `#tournament-entry-cta` |
| `css/` | `.entry-cta` 系、`.btn-entry` |
| DB（RLS） | `entries_insert`・`entries_delete` のうち、本人に許している条件（運営の分は残す） |
| DB（関数） | `enter_tournament_as_team`、`cancel_team_entry` |

## 2. 選手によるゲームカウントの入力

| 場所 | 消すもの |
|---|---|
| `js/matchChat.js` | `resultForm` と、`renderResultBody` の中でそれを出している部分 |
| `js/db.js` | `reportMatchResult` |
| DB（関数） | `report_match_result`、`my_entrant_id`、`round_is_started` |

`scoreInput` は運営用の `adminConfirmForm` でも使っているので、4 と一緒に消す。

## 3. 「運営に報告」ボタン

| 場所 | 消すもの |
|---|---|
| `js/matchChat.js` | `renderReports`、`syncReportControls`、`notifyReportsChanged`、`reportChipHtml`、報告フォームの送信処理 |
| `js/bracketView.js`・`js/app.js` | 未対応の報告の印（`openChatReports` を使っている箇所） |
| `js/state.js` | `chatReports`、`openChatReports` |
| `js/db.js` | `reportMatchChat`、`resolveChatReport`、`refreshChatReports`、`loadAll` の `chatReports` |
| `index.html` | `#match-chat-reports`、`#match-chat-report-form`、`#match-chat-report-btn` |
| DB | `match_chat_reports` テーブルと、RLSの `reports_select`・`reports_insert`・`reports_update` |

選手ページと大会ページの「通報する」（`player_reports`・`tournament_reports`）は別の機能で、**残す**。

## 4. 大会の運営の操作（ボットの `bot_` 関数へ移したもの）

| 場所 | 消すもの | 代わり |
|---|---|---|
| `index.html`・`js/app.js` | 大会の作成フォーム | `bot_create_tournament`・`bot_open_tournament` |
| `index.html`・`js/app.js` | 大会情報の編集フォーム | `bot_update_tournament` |
| `js/entries.js` | `adminControls`、`closeRecruitmentAndStart` | `bot_open_tournament`・`bot_start_tournament`・`bot_remove_entry` |
| `js/organizerPicker.js` | 大会の運営を選ぶ欄 | `bot_add_organizer`・`bot_remove_organizer` |
| `js/bracketView.js`・`js/app.js` | 回戦の開始と配信台決め、組み合わせの入れ替え | `bot_start_round`・`bot_swap_entrants` |
| `js/matchChat.js` | `adminConfirmForm`、`editConfirmedRow` | `bot_set_result` |
| `js/app.js` | `renderResultSection` の「結果を確定する」「確定を取り消す」 | `bot_finish_tournament`・`bot_set_result` |

## 一緒に直す文章

`pages/guide.html`（3・4・5）、`index.html` のホームの紹介文、`pages/terms.html`、
`pages/privacy.html`、`js/seo.js` の説明文、`README.md`、`doc/design.md`。
