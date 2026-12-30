// 大会をランキングに反映するかどうかの条件判定。
//
// サイトの大会は、終わればすべてランキングに入る。例外は3つだけ。
//   ① 参加が4人に満たない大会
//      大会はだれでも開けるので、2人で大会を繰り返して順位を上げられないようにする
//   ② チーム戦（個人の勝敗として数えられない。Discordで開く大会は必ず 1v1）
//   ③ サイトの持ち主が外した大会（tournaments.ranking_opt_in が偽）
//      いたずらの大会を外すためのもの。大会の運営には外させない
//      ── 負けた運営が、自分の大会を外せてしまうため
//
// 判定は保存せず、そのつど大会の内容から算出する（tournamentTier.js と同じ方針）。
// 参加人数は募集中に増えるので、値を持たせると実態とずれてしまうため。
export const RANKED_MIN_PARTICIPANTS = 4;

// 対戦方法。ranked が true のものだけがランキングのスコア計算に入る。
// キーはDBの tournaments.match_type にそのまま入る値。
export const MATCH_TYPES = {
  '1v1': { label: '1v1', ranked: true },
  relay: { label: 'リレー', ranked: true },
  '2v2': { label: '2v2', ranked: false },
  other: { label: 'その他', ranked: false },
};

// 表示用の対戦方法名。「その他」は運営が書いた説明をそのまま見せる。
// 未設定（この機能より前に作られた大会）は空欄ではなく理由が分かる文言にする。
export function matchTypeLabel(tournament) {
  const type = MATCH_TYPES[tournament.matchType];
  if (!type) return '未設定';
  if (tournament.matchType === 'other' && tournament.matchTypeNote) {
    return `その他（${tournament.matchTypeNote}）`;
  }
  return type.label;
}

// 大会がランキングの対象になるか。画面で言い分けられるよう、条件ごとに返す。
//   countable 個人の勝敗として数えられる対戦方法か
//   enough    参加人数が足りているか（募集中は、これから増える）
//   excluded  サイトの持ち主が外したか
//   eligible  上のすべてを満たすか（終わっているかどうかは見ない）
export function rankingEligibility(tournament) {
  const countable = Boolean(MATCH_TYPES[tournament.matchType]?.ranked);
  const enough = tournament.entrantCount >= RANKED_MIN_PARTICIPANTS;
  // 値が無いとき（undefined）は「入れる」とみなす
  const excluded = tournament.rankingOptIn === false;
  return { countable, enough, excluded, eligible: countable && enough && !excluded };
}

// いま、その大会の試合を計算に入れるか。途中の大会は入れない
// （試合が進むたびに順位が揺れ、結果の訂正でも動いてしまうため）。
export function isRankedTournament(tournament) {
  return tournament.status === 'finished' && rankingEligibility(tournament).eligible;
}
