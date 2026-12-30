// 大会が「いま何を受け付けているか」を1か所で決める。
//
// 【なぜ切り出したか】
//   同じ判断が、離れた2か所で要る。
//     * 状態の札に何と書くか（js/entries.js のカードと、js/app.js の大会のページ）
//     * 構造化データの eventStatus に何を入れるか（js/seo.js → worker/index.js）
//   それぞれの場所で `status === 'recruiting'` を書いていくと、定員や締切の扱いが
//   少しずつ食い違う ── 画面には「締切を過ぎた」と出ているのに
//   検索結果には「開催予定」と出るのに実は満員、といった形で表に出る。
//   だから判断そのものはここに集め、呼ぶ側は結果を読むだけにする。
//
// 【このファイルは何も読み込まない】
//   state.js も DOM も触らない。渡された大会1件だけを見て答える。
//   worker/index.js（Cloudflare 上）からも同じ判断を使うため。

// 進行状況の呼び名。
//
// 【draft（準備中）はここに無い】画面に出す状態は「募集中・進行中・終了」の3つだけ。
//
// 公開前の大会には、状態そのものを出さない ── タグが付くのは「公開する」を
// 押した瞬間からで、そこで初めて「募集中」になる。
//
// 公開前に「募集中」と出すと、まだ誰も入れないのに募集が始まったように見える。
// 状態の言葉は、その状態に本当になってから出す。
// まだ公開されていないことは、ページ先頭の帯（js/entries.js の draftNotice）が言う。
export const STATUS_LABELS = {
  recruiting: '募集中',
  running: '進行中',
  finished: '終了',
};

// 出場枠の数え方の呼び名。チーム戦の定員16は「16チーム」であって16人ではない。
export function entrantUnit(tournament) {
  return tournament?.matchType === '2v2' ? 'チーム' : '人';
}

// 大会の規模の表示。ブラケットの枠になるのはチーム戦ではチームなので、
// 「16チーム」を主にしつつ、実際に出た人数も添える。
// 数えるのは、出場者の行を読み込んでいない大会でも出せる entrantCount / participantCount
// （一覧では行そのものを持っていない。js/state.js の説明を参照）。
export function entrantCountLabel(tournament) {
  const count = `${tournament.entrantCount}${entrantUnit(tournament)}`;
  return tournament.matchType === '2v2' ? `${count}（${tournament.participantCount}人）` : count;
}

// 締切のDate。未設定と、壊れた値（手で書き換えられた場合）はどちらも null にして、
// 呼び出し側では「締切が無い」と同じ扱いにする。
export function entryDeadlineAt(tournament) {
  if (!tournament?.entryDeadline) return null;
  const at = new Date(tournament.entryDeadline);
  return Number.isNaN(at.getTime()) ? null : at;
}

// 残り枠。数えるのは出場枠なので、チーム戦ではチーム数で見る
// （DBの定員トリガーが count(distinct coalesce(team_id, player_id)) で数えるのと同じ）。
// 定員を決めていない大会では null（＝上限なし）。
export function remainingSlots(tournament) {
  if (tournament?.capacity == null) return null;
  return Math.max(0, tournament.capacity - (tournament.entrantCount ?? 0));
}

// 大会の受付状況。
//
// 返すもの:
//   key           … 'draft' | 'open' | 'deadline-passed' | 'full' | 'running' | 'finished'
//   label         … 画面に出す短い言葉。バッジの文字になる
//   tone          … 色分けの手がかり（css の .status-chip.status-*）。
//                   【色だけで意味を伝えない】label を必ず一緒に出すこと。
//                   色の見え方は人によって違い、白黒印刷でも消える。
//   deadlineAt / deadlinePassed / remaining … 締切と残り枠（画面で使う）
//
// 締切を過ぎるとボットが締め切って進行中に変える。「締切時刻を過ぎています」が出るのは、
// それまでの短い間と、人数が足りずに運営が日程を変えるのを待っているあいだ。
export function entryState(tournament, now = Date.now()) {
  const status = tournament?.status;
  const deadlineAt = entryDeadlineAt(tournament);
  const remaining = remainingSlots(tournament);

  const base = { deadlineAt, deadlinePassed: false, remaining };

  if (status === 'finished') {
    return {
      ...base, key: 'finished', label: '終了', tone: 'finished',
    };
  }

  if (status === 'running') {
    return {
      ...base, key: 'running', label: '進行中', tone: 'running',
    };
  }

  // 公開前。状態の言葉は出さない（label は空。上の STATUS_LABELS の説明を参照）。
  // 呼ぶ側は label が空ならタグごと出さないこと。
  if (status === 'draft') {
    return {
      ...base, key: 'draft', label: '', tone: 'draft',
    };
  }

  // ここから先は募集中。
  if (remaining === 0) {
    return {
      ...base, key: 'full', label: '定員に達しました', tone: 'pending',
    };
  }

  if (deadlineAt && deadlineAt.getTime() <= now) {
    return {
      ...base, deadlinePassed: true,
      key: 'deadline-passed', label: '締切時刻を過ぎています', tone: 'pending',
    };
  }

  return {
    ...base, key: 'open', label: '募集中', tone: 'recruiting',
  };
}

// 構造化データ（schema.org）の eventStatus。
//
// このサイトの状態（準備中・募集中・進行中・終了）はどれも「予定どおり」の並びで、
// 中止や延期にあたるものが無い。中止・延期を持てるようにしたときだけここを足す
// （schema.org 側は EventPostponed / EventCancelled / EventMovedOnline を持つ）。
//
// バッジと同じ entryState から導くのは、二重管理にしないため ── 片方だけ直すと、
// 画面には「終了」と出ているのに検索結果では「開催予定」のまま、という形でずれる。
export function eventStatusOf(tournament) {
  const { key } = entryState(tournament);
  switch (key) {
    // いまは全部これに落ちる。switch の形にしてあるのは、増えたときに
    // 「どの状態がどれに対応するのか」をここだけ見れば足りるようにするため。
    case 'draft':
    case 'open':
    case 'deadline-passed':
    case 'full':
    case 'running':
    case 'finished':
    default:
      return 'https://schema.org/EventScheduled';
  }
}
