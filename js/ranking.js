import { bestAchievement } from './playerStats.js';
import { isRankedTournament } from './rankingEligibility.js';
import { getEntrantMemberIds, UNKNOWN_PLAYER_NAME } from './state.js';
import { tournamentDayKey } from './util.js';

// LumiRank軽量版：相手の強さで重み付けした反復スコアリングのみを残した最小実装。
// doc/design.md の「8. ランキング方式」に準拠する。
export const RANKING_CONFIG = {
  initialScore: 1000,   // 全選手の初期スコア（相対値のみ意味を持つ）
  scoreSpread: 400,     // このスコア差で期待勝率が約91%（10:1）になる物差し
  priorMatches: 2,      // 全員に足す「初期値の仮想相手との引き分け」の回数
  maxIterations: 200,   // 収束しない場合の安全上限（実データでは十数回で収束する）
  convergenceEpsilon: 0.01,
  maxStepPerIteration: 400, // 1回の更新で動かせる上限（発散止め）
  scaleTarget: 100,     // #1のスコアをこの値にスケーリングする
  minMatches: 3,        // この数の試合をするまでは順位を付けない
};

// スコア差から期待勝率を出す。Eloと同じロジスティック曲線で、
// scoreSpread（400）点の差がついていると強い側の期待勝率が約91%になる。
//
// 【この関数がランキングの中心にある理由】
// 勝敗を「期待勝率とのズレ」で測るため。格上に勝てば大きく上がり、格下に勝っても
// ほとんど上がらない ── その差を作るのがこの曲線で、勝ち星をただ数える方式や、
// 1試合ごとの観測値を平均する方式では作れない（doc/design.md 8章の「averaging方式で
// 起きた不都合」）。
export function winProbability(scoreA, scoreB) {
  return 1 / (1 + 10 ** ((scoreB - scoreA) / RANKING_CONFIG.scoreSpread));
}

// 大会規模による重み。tournament.weight が未設定(null)の場合は出場枠の数から暫定算出する。
// （ここに来るのは1v1・リレーの大会だけなので、出場枠＝参加人数）
function getTournamentWeight(tournament) {
  if (tournament.weight != null) return tournament.weight;
  return tournament.entrantCount;
}

// 各ランキングエントリに、前回公開時点の順位（previousRank）を付与する。
// 前回ランキングに存在しなかった選手は previousRank が null になり、新規ランクイン扱いにできる。
export function withRankChange(rankings, previousRankings) {
  const prevRankById = new Map((previousRankings ?? []).map((r) => [r.id, r.rank]));
  return rankings.map((r) => ({
    ...r,
    previousRank: prevRankById.has(r.id) ? prevRankById.get(r.id) : null,
  }));
}

// previousRank と現在の rank から表示用のラベル・色分けクラスを決める。
// previousRank が undefined（古い形式の公開データ等）の場合は表示自体を呼び出し側で省く想定。
export function rankChangeInfo(previousRank, rank) {
  if (previousRank == null) return { label: 'NEW', className: 'new' };
  const diff = previousRank - rank; // 正の値 = 順位が上がった（数値が減った）
  if (diff > 0) return { label: `▲${diff}`, className: 'up' };
  if (diff < 0) return { label: `▼${-diff}`, className: 'down' };
  return { label: '―', className: 'same' };
}

// カレンダーで選んだ開始日・終了日（'YYYY-MM-DD' 文字列。どちらも省略可）から
// ランキングをまとめて計算する。順位発表の画面（js/reveal.js）が、発表するランキングの
// プレビューと「前回の順位」の保存の両方で同じ計算を要るため共通化してある。
export function computeRankingsForRange(state, { start = null, end = null } = {}) {
  const filteredMatches = filterMatchesByRange(state, { start, end });
  return {
    periodStart: start,
    periodEnd: end,
    rankings: computeRankings({ ...state, matches: filteredMatches }),
  };
}

// 大会の開催日が start〜end（どちらも 'YYYY-MM-DD'）の範囲に入っている試合だけを残す。
// 日付未設定の大会の試合は対象外とする（いつの試合か判定できないため）。
// start・end はどちらも省略可（null）で、省略した側は無制限になる。
// 両方省略なら全期間（フィルタなし）。
//
// 【ISO文字列のまま比べないこと】開催日時は timestamptz になった
// （supabase/migration-026.sql）。ISOはUTCで来るので、日本時間の朝9時より前に
// 始まる大会は前日の日付を持つ ── 集計期間の端にいる大会が、丸ごと外れたり
// 紛れ込んだりする。地域時刻の日付（tournamentDayKey）に直してから比べる。
export function filterMatchesByRange(state, { start = null, end = null } = {}) {
  if (!start && !end) return state.matches;

  const dateByTournament = new Map(
    state.tournaments.map((t) => [t.id, tournamentDayKey(t.date)]),
  );
  return state.matches.filter((m) => {
    const date = dateByTournament.get(m.tournamentId);
    if (!date) return false;
    if (start && date < start) return false;
    if (end && date > end) return false;
    return true;
  });
}

// 試合一覧から「選手ID -> 出場した大会IDのSet」を作る。
//
// チーム戦の試合は選手列が空なので、チームのメンバー全員に出場を数える。
// これは「その大会に出たか」を集めるだけで、勝敗のスコアには影響しない
// （スコアに使う rankedMatches にチーム戦の試合は含まれない）。数えておかないと
// 2v2で優勝しても、ランキングカードの「好成績」に選ばれなくなる。
function countTournamentsByPlayer(matches) {
  const byPlayer = new Map();
  matches.forEach((m) => {
    const ids = m.winnerTeamId
      ? [
        ...getEntrantMemberIds(m.tournamentId, m.winnerTeamId),
        ...getEntrantMemberIds(m.tournamentId, m.loserTeamId),
      ]
      : [m.winnerId, m.loserId];

    ids.forEach((id) => {
      if (!id) return;
      if (!byPlayer.has(id)) byPlayer.set(id, new Set());
      byPlayer.get(id).add(m.tournamentId);
    });
  });
  return byPlayer;
}

// 反復スコアリングの本体。収束したスコアと、計算に使った材料をそのまま返す。
//
// 順位を出す computeRankings と、大会ごとの寄与を出す scoreContributionsByPlayer が
// まったく同じ計算を二度書かないために切り出してある。片方だけ式をいじると
// 「発表画面に出る根拠」と「実際の順位」が食い違うので、必ずここを直すこと。
//
// 【何を解いているか】
// 各選手にスコアを1つ与え、「そのスコア差から出る期待勝率で、実際の勝敗がいちばん
// 起こりやすくなる」組み合わせを探す（Elo／Bradley-Terryの最尤推定）。1試合ごとに
//
//   勝ち星の余剰 = 実際の結果(勝ち1 / 負け0) − 期待勝率
//
// を集め、これが釣り合う位置までスコアを動かす。格上に勝てば余剰が大きく、格下に
// 勝ってもほぼ0 ── だから「勝ち上がった選手が、初戦で負けた選手と並ぶ」ことは起きない。
//
// 【試合数の少ない選手の扱い（priorMatches）】
// 全員に「初期値と同じ強さの仮想相手と priorMatches 回引き分けた」ぶんを足してある。
// これが無いと、1試合しかしていない無敗の選手が無限に上がってしまう（優勝者も同じ）。
// 引き戻す力があるので、試合数が少ない選手のスコアは初期値の近くに留まり、
// 試合を重ねた選手ほど自分の成績どおりの位置まで動ける。
//
// 【解き方】
// 選手ごとに1階微分（勝ち星の余剰）と2階微分（そのスコア帯で1点動かしたときの効き）を
// 出し、その比だけ動かす（対角ニュートン法）。全選手を同時に更新し、動きが
// convergenceEpsilon 未満になったら収束とみなす。実データでは十数回で収まる。
function runScoring(state) {
  const { matches, tournaments } = state;

  const rankedTournamentIds = new Set(
    tournaments.filter(isRankedTournament).map((t) => t.id),
  );
  // スコアの無い試合は不戦勝（supabase/schema.sql の bot_save_result）。
  // 実際には戦っていないので、強さの材料にも試合数にも入れない。
  const rankedMatches = matches.filter((m) => m.score && rankedTournamentIds.has(m.tournamentId));

  const participantIds = new Set();
  rankedMatches.forEach((m) => {
    participantIds.add(m.winnerId);
    participantIds.add(m.loserId);
  });
  if (participantIds.size === 0) {
    return {
      scores: new Map(), participantIds, rankedMatches, weightOf: () => 1,
    };
  }

  // 重みの平均は「実際に集計する大会」だけで取る。対象外の大会を混ぜると、
  // 各試合の相対的な重み（rawWeight / avgWeight）が実態からずれる。
  const weightByTournament = new Map();
  tournaments.forEach((t) => {
    if (rankedTournamentIds.has(t.id)) weightByTournament.set(t.id, getTournamentWeight(t));
  });
  const weightValues = [...weightByTournament.values()];
  const avgWeight = weightValues.length
    ? weightValues.reduce((a, b) => a + b, 0) / weightValues.length
    : 1;

  // 各試合の重み。平均を1にした相対値で、大きい大会の1勝ほど大きくスコアを動かす。
  const weightOf = (tournamentId) => {
    const rawWeight = weightByTournament.get(tournamentId) ?? avgWeight;
    return avgWeight > 0 ? rawWeight / avgWeight : 1;
  };

  const {
    initialScore, scoreSpread, priorMatches,
    maxIterations, convergenceEpsilon, maxStepPerIteration,
  } = RANKING_CONFIG;

  // 選手と試合を番号で引く配列に並べ直してから回す。反復のたびに全試合を通るので、
  // ID（文字列）で引く Map のままだと、ここが計算時間のほとんどを占める
  // （サーバー側の /ranking.json は、1回に使える計算時間が短い）。
  const ids = [...participantIds];
  const indexOf = new Map(ids.map((id, i) => [id, i]));
  const winners = Int32Array.from(rankedMatches, (m) => indexOf.get(m.winnerId));
  const losers = Int32Array.from(rankedMatches, (m) => indexOf.get(m.loserId));
  const weights = Float64Array.from(rankedMatches, (m) => weightOf(m.tournamentId));
  const current = new Float64Array(ids.length).fill(initialScore);

  // surplus: 勝ち星の余剰（実際の結果 − 期待勝率）の合計。プラスなら上げる方向。
  // information: そのスコア帯で1点動かしたときの効きの大きさ。勝率が五分に近い試合ほど
  // 大きく、力量差がはっきりしている試合ほど小さい（＝動かしても情報が増えない）。
  const surplus = new Float64Array(ids.length);
  const information = new Float64Array(ids.length);

  for (let iter = 0; iter < maxIterations; iter += 1) {
    surplus.fill(0);
    information.fill(0);

    for (let k = 0; k < winners.length; k += 1) {
      const winner = winners[k];
      const loser = losers[k];
      const winnerProb = winProbability(current[winner], current[loser]);
      // 勝者から見た余剰。敗者にはそのまま符号を反転して入る（合計は必ず釣り合う）。
      const gain = weights[k] * (1 - winnerProb);
      const info = weights[k] * winnerProb * (1 - winnerProb);

      surplus[winner] += gain;
      surplus[loser] -= gain;
      information[winner] += info;
      information[loser] += info;
    }

    let maxDelta = 0;
    for (let i = 0; i < current.length; i += 1) {
      // 仮想相手（初期値）との引き分けを priorMatches 回ぶん足す。実際の試合とまったく
      // 同じ形で足すので、試合数が増えれば自然に効きが薄れていく。
      const priorProb = winProbability(current[i], initialScore);
      const totalSurplus = surplus[i] + priorMatches * (0.5 - priorProb);
      const totalInfo = information[i] + priorMatches * priorProb * (1 - priorProb);

      // 余剰（勝ち星の単位）を、効きの大きさでスコアの単位（点）に直す。
      // Math.LN10 は、期待勝率が10のべき乗で書かれていることから出てくる係数。
      const rawStep = (scoreSpread * totalSurplus) / (Math.LN10 * Math.max(totalInfo, 1e-9));
      const step = Math.max(-maxStepPerIteration, Math.min(maxStepPerIteration, rawStep));

      maxDelta = Math.max(maxDelta, Math.abs(step));
      // この周の余剰はもう集め終わっているので、ここで書き換えても全員同時の更新になる
      current[i] += step;
    }

    if (maxDelta < convergenceEpsilon) break;
  }

  const scores = new Map(ids.map((id, i) => [id, current[i]]));
  return { scores, participantIds, rankedMatches, weightOf };
}

// 選手ごとに「どの大会がスコアを押し上げたか」を、効いた順に並べて返す。
// 戻り値: Map<選手ID, [{ tournamentId, impact, matchCount, wins, losses }]>（impact降順）
//
// 【impact とは】
// その大会で挙げた「勝ち星の余剰」の合計 ── 実際の勝ち数から、スコアどおりなら
// そうなったはずの期待勝ち数を引いた値（大会規模の重み付き）。スコアはこの余剰が
// 釣り合う位置で決まるので（runScoring）、余剰がプラスの大会はスコアを押し上げ、
// マイナスの大会は押し下げている。単位は点ではなく勝ち星で、大会どうしを比べるための
// 物差しとしてだけ使う。
//
// 【なぜ順位ではなくこれで選ぶのか】
// 少人数の大会で優勝するより、強豪ぞろいの大会で上位に食い込むほうがスコアには効く
// ── その差がこの方式の要点で、発表画面はこちらの順で3件を選ぶ。負けた試合でも、
// 期待勝率より上の内容（＝格上との対戦）なら余剰はマイナスに振れにくい。
//
// 期待勝率は収束後のスコアで取り直す。反復の途中の値には、まだ動いているスコアが
// 混ざっていて、大会どうしを比べる物差しにならないため。
export function scoreContributionsByPlayer(state) {
  const { scores, rankedMatches, weightOf } = runScoring(state);

  const byPlayer = new Map();
  const observe = (playerId, tournamentId, gained, won) => {
    if (!playerId) return;
    if (!byPlayer.has(playerId)) byPlayer.set(playerId, new Map());
    const byTournament = byPlayer.get(playerId);
    if (!byTournament.has(tournamentId)) {
      byTournament.set(tournamentId, {
        tournamentId, impact: 0, matchCount: 0, wins: 0, losses: 0,
      });
    }
    const row = byTournament.get(tournamentId);
    row.impact += gained;
    row.matchCount += 1;
    if (won) row.wins += 1;
    else row.losses += 1;
  };

  rankedMatches.forEach((m) => {
    const weight = weightOf(m.tournamentId);
    const winnerProb = winProbability(scores.get(m.winnerId), scores.get(m.loserId));
    const gain = weight * (1 - winnerProb);
    observe(m.winnerId, m.tournamentId, gain, true);
    observe(m.loserId, m.tournamentId, -gain, false);
  });

  const result = new Map();
  byPlayer.forEach((byTournament, playerId) => {
    result.set(playerId, [...byTournament.values()]
      .sort((a, b) => b.impact - a.impact));
  });
  return result;
}

// 選手ごとの、順位の対象になる試合の数。順位が付くまであと何試合かを出すのに使う。
export function rankedMatchCounts(state) {
  const counts = new Map();
  runScoring(state).rankedMatches.forEach((m) => {
    [m.winnerId, m.loserId].forEach((id) => counts.set(id, (counts.get(id) ?? 0) + 1));
  });
  return counts;
}

// state（players/tournaments/matches）からランキングを計算する。
// 戻り値: [{ id, name, score, wins, losses, tournamentsPlayed, bestAchievement, rank }]
// （順位の昇順。試合が minMatches に満たない選手と、利用停止中の選手は入らない）
//
// スコアの計算に使うのは「ランキング反映の条件を満たす、終わった大会」の試合だけ
// （条件は js/rankingEligibility.js）。ただし好成績（bestAchievement）は
// 条件を満たさない大会からも選ぶ。優勝は優勝として讃えたいが、チーム戦の勝敗まで
// スコアに混ぜると個人の実力指標として成り立たなくなるため。
export function computeRankings(state) {
  const { matches, players } = state;
  const { scores, participantIds, rankedMatches } = runScoring(state);
  if (participantIds.size === 0) return [];

  // 表示に使う出場大会数は、スコアの根拠と揃えて反映対象の大会だけを数える。
  const tournamentsPlayedByPlayer = countTournamentsByPlayer(rankedMatches);
  // 好成績はスコアと違い、対象外の大会も含めて集計期間内の全出場大会から選ぶ。
  const allTournamentsByPlayer = countTournamentsByPlayer(matches);
  const playerById = new Map(players.map((p) => [p.id, p]));

  const wins = new Map();
  const losses = new Map();
  rankedMatches.forEach((m) => {
    wins.set(m.winnerId, (wins.get(m.winnerId) ?? 0) + 1);
    losses.set(m.loserId, (losses.get(m.loserId) ?? 0) + 1);
  });

  const listed = [...participantIds]
    .map((id) => ({ id, wins: wins.get(id) ?? 0, losses: losses.get(id) ?? 0 }))
    .filter((r) => r.wins + r.losses >= RANKING_CONFIG.minMatches
      && !playerById.get(r.id)?.bannedAt)
    // まったく同じ形の成績では、小数点まで同じスコアになりうる。計算の端数だけで
    // 上下が付かないように丸め、同じなら勝ち数で比べる。それも同じなら同じ順位にする
    // （IDで並べるのは、読み込むたびに並びが変わらないようにするためだけ）。
    .map((r) => ({ ...r, raw: Math.round(scores.get(r.id) * 1e4) / 1e4 }))
    .sort((a, b) => b.raw - a.raw || b.wins - a.wins || (a.id < b.id ? -1 : 1));
  if (listed.length === 0) return [];

  // 順位が付いた人の中の1位を、ちょうど100点にする
  const scale = listed[0].raw > 0 ? RANKING_CONFIG.scaleTarget / listed[0].raw : 1;

  let rank = 0;
  return listed.map((r, i) => {
    const above = listed[i - 1];
    if (!above || above.raw !== r.raw || above.wins !== r.wins) rank = i + 1;
    return {
      id: r.id,
      // 引けないときにIDを出さない（js/state.js の UNKNOWN_PLAYER_NAME を参照）。
      // 選手の行はあとから取ることが多いので、画面に出す側で名前を引き直すこと。
      name: playerById.get(r.id)?.currentName ?? UNKNOWN_PLAYER_NAME,
      score: r.raw * scale,
      wins: r.wins,
      losses: r.losses,
      tournamentsPlayed: tournamentsPlayedByPlayer.get(r.id)?.size ?? 0,
      bestAchievement: bestAchievement(r.id, allTournamentsByPlayer.get(r.id) ?? new Set()),
      rank,
    };
  });
}

// いまのランキング（全期間）。サイトの順位表と選手ページに出すもの。
//
// 順位の動き（▲▼）は「最後に終わった大会を除いて計算した順位」との差で出す。
// 前の順位をどこにも保存しなくてよく、結果をあとから直しても食い違わない。
// 比べる相手が無いとき（まだ1大会だけ）は previousRank を付けない
// ── 付けると全員が NEW になる。
//
// 戻り値の tournaments は、計算に入った大会（新しく終わった順）。
export function computeCurrentRankings(state) {
  const endedAt = (t) => Date.parse(t.finishedAt ?? t.date) || 0;
  const tournaments = state.tournaments
    .filter(isRankedTournament)
    .sort((a, b) => endedAt(b) - endedAt(a));

  const rankings = computeRankings(state);
  const before = computeRankings({
    ...state, tournaments: state.tournaments.filter((t) => t !== tournaments[0]),
  });
  return {
    tournaments,
    rankings: before.length > 0 ? withRankChange(rankings, before) : rankings,
  };
}
