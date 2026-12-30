import { newId } from './state.js';

// 対戦表の組み立てと読み取り。組み立て（createBracket）を使うのはDiscordのボットだけで、
// サイトは読むだけ。結果の反映・修正・入れ替えはDBの関数が行う。
//
// このファイルが扱う「出場枠（entrant）」は、個人戦なら選手、チーム戦（2v2）ならチーム。
// ブラケットのJSONに入るIDはどちらもuuidで形が同じなので、生成・進行のロジックは
// どちらの大会でもそのまま動く。名前の解決だけが js/bracketView.js で分岐する。
// フィールド名（player1Id / player2Id）は保存済みのJSONと合わせるため変えていない。

// 次の2のべき乗を返す（n=1の場合も2を返す：1人トーナメントは成立しないため呼び出し側で弾く）
export function nextPowerOfTwo(n) {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

// 標準的なブラケットのシード配置順を返す（例: size=8 -> [1,8,4,5,2,7,3,6]）
// 上位シードほど後の対戦相手が弱くなるよう、対戦表の対角に配置される。
export function seedOrder(size) {
  let positions = [1];
  while (positions.length < size) {
    const doubled = positions.length * 2;
    const next = [];
    positions.forEach((p) => {
      next.push(p);
      next.push(doubled + 1 - p);
    });
    positions = next;
  }
  return positions;
}

// ラウンド名を決定する。決勝=F、準決勝=SF、準々決勝=QFとし、それより前はR1,R2,...とする。
export function roundName(totalRounds, roundIndex) {
  const fromEnd = totalRounds - roundIndex;
  if (fromEnd === 1) return 'F';
  if (fromEnd === 2) return 'SF';
  if (fromEnd === 3) return 'QF';
  return `R${roundIndex + 1}`;
}

// 画面に出す回戦名。対戦表のデータが持っているのは上の短い記号なので、出すときに
// 言葉へ直す（対戦表と配信スコアボードで同じものを使う）。
const ROUND_LABELS = { F: '決勝', SF: '準決勝', QF: '準々決勝' };

export function roundLabel(name) {
  if (ROUND_LABELS[name]) return ROUND_LABELS[name];
  const early = /^R(\d+)$/.exec(name ?? '');
  return early ? `${early[1]}回戦` : name ?? '';
}

function findMatchById(bracket, matchId) {
  for (const round of bracket.rounds) {
    const m = round.matches.find((x) => x.id === matchId);
    if (m) return m;
  }
  return null;
}

function makeEmptyMatch(round) {
  return {
    id: newId(),
    round,
    player1Id: null,
    player2Id: null,
    winnerId: null,
    loserId: null,
    score: null,
    confirmed: false,
    isBye: false,
    nextMatchId: null,
    nextSlot: null,
  };
}

// 勝者を確定させ、次ラウンドの対応スロットへ進出させる（BYE解決にも使う共通処理）。
//
// 三位決定戦を置いている大会では、準決勝に loserNextMatchId が入っている。
// 負けた側もそこへ送る（BYEは対戦が成立していないので敗者がおらず、何も送らない）。
function applyWinner(bracket, match, winnerId, score, isBye, isWalkover) {
  match.winnerId = winnerId;
  match.loserId = isBye ? null : (match.player1Id === winnerId ? match.player2Id : match.player1Id);
  match.score = isBye ? null : score;
  match.confirmed = true;
  match.isBye = !!isBye;
  match.isWalkover = !!isWalkover;

  advanceTo(bracket, match.nextMatchId, match.nextSlot, winnerId);
  if (match.loserId) advanceTo(bracket, match.loserNextMatchId, match.loserNextSlot, match.loserId);
}

function advanceTo(bracket, matchId, slot, entrantId) {
  if (!matchId) return;
  const target = findMatchById(bracket, matchId);
  if (!target) return;
  if (slot === 1) target.player1Id = entrantId;
  else target.player2Id = entrantId;
}

function resolveIfBye(bracket, match) {
  if (match.confirmed) return;
  const { player1Id, player2Id } = match;
  if (player1Id && !player2Id) applyWinner(bracket, match, player1Id, null, true);
  else if (player2Id && !player1Id) applyWinner(bracket, match, player2Id, null, true);
}

// 三位決定戦を開ける条件。準決勝の敗者2人がそろうことが要る。
//
// 出場枠が3つ以下だと準決勝の片方が不戦勝（BYE）になり、敗者が1人しか出ない。
// 表の大きさ（bracketSize）ではなく実際の出場枠数で見るのは、4枠の表に3人しか
// いない場合がまさにこれに当たるため。準決勝そのものが無い2枠の表も同じ理由で外れる。
export const THIRD_PLACE_MIN_ENTRANTS = 4;

export function canHoldThirdPlaceMatch(entrantCount) {
  return entrantCount >= THIRD_PLACE_MIN_ENTRANTS;
}

// シード順（seededEntrantIds[0] = 1位シード）でシングルエリミネーションのブラケットを生成する。
// 出場枠が2のべき乗でない場合は上位シードにBYE（不戦勝）を割り当てる。
//
// options.thirdPlace: 三位決定戦を置くか（大会作成時の設定。条件を満たさない場合は無視する）
export function createBracket(tournamentId, seededEntrantIds, { thirdPlace = false } = {}) {
  const k = seededEntrantIds.length;
  if (k < 2) throw new Error('出場枠が2つ以上必要です。');

  const bracketSize = nextPowerOfTwo(k);
  const order = seedOrder(bracketSize);
  const slots = order.map((seedNum) => (seedNum <= k ? seededEntrantIds[seedNum - 1] : null));
  return createBracketFromSlots(tournamentId, slots, {
    thirdPlace: thirdPlace && canHoldThirdPlaceMatch(k),
  });
}

// 1回戦の枠の並び（slots[0]とslots[1]が第1試合、以下2つずつ。空きはnull）から組み立てる。
function createBracketFromSlots(tournamentId, slots, { thirdPlace = false } = {}) {
  const bracketSize = slots.length;
  const totalRounds = Math.log2(bracketSize);

  const rounds = [];
  const round0Matches = [];
  for (let i = 0; i < slots.length; i += 2) {
    const m = makeEmptyMatch(roundName(totalRounds, 0));
    m.player1Id = slots[i];
    m.player2Id = slots[i + 1];
    round0Matches.push(m);
  }
  rounds.push({ name: roundName(totalRounds, 0), matches: round0Matches });

  let prevRoundMatches = round0Matches;
  for (let r = 1; r < totalRounds; r += 1) {
    const roundMatches = [];
    for (let i = 0; i < prevRoundMatches.length; i += 2) {
      const m = makeEmptyMatch(roundName(totalRounds, r));
      roundMatches.push(m);
      prevRoundMatches[i].nextMatchId = m.id;
      prevRoundMatches[i].nextSlot = 1;
      prevRoundMatches[i + 1].nextMatchId = m.id;
      prevRoundMatches[i + 1].nextSlot = 2;
    }
    rounds.push({ name: roundName(totalRounds, r), matches: roundMatches });
    prevRoundMatches = roundMatches;
  }

  const bracket = { tournamentId, bracketSize, totalRounds, rounds };

  // 三位決定戦は、決勝ラウンドの2試合目として持つ。
  //
  // 別の場所（bracket.thirdPlaceMatch のような独立した欄）に置くと、試合を1件ずつ
  // 辿っている処理——結果の確定・対戦の案内・回戦の開始・DBへの書き戻し——を
  // すべて「そこも見る」形に直さなければならない。決勝と同じ回戦で行うものなので、
  // 決勝ラウンドに並べておけば、rounds を歩く既存の処理がそのまま拾ってくれる。
  // 表の中での置き場所だけは別扱いになるので、印（isThirdPlace）を付けておく。
  if (thirdPlace && totalRounds >= 2) {
    const semiFinals = rounds[totalRounds - 2].matches;
    const thirdPlaceMatch = makeEmptyMatch('3位決定戦');
    thirdPlaceMatch.isThirdPlace = true;
    rounds[totalRounds - 1].matches.push(thirdPlaceMatch);

    // 準決勝は勝者を決勝へ、敗者をこの試合へ送る（上の枠の敗者が player1 側）
    semiFinals.forEach((semi, i) => {
      semi.loserNextMatchId = thirdPlaceMatch.id;
      semi.loserNextSlot = i + 1;
    });
  }

  // BYEが絡む対戦は1回戦にのみ発生するため、生成直後にまとめて自動解決する。
  rounds[0].matches.forEach((m) => resolveIfBye(bracket, m));

  return bracket;
}

// 決勝。三位決定戦を置いている大会では最終ラウンドに2試合あるので、印で見分ける。
function finalMatchOf(bracket) {
  const finalRound = bracket?.rounds[bracket.rounds.length - 1];
  return finalRound?.matches.find((m) => !m.isThirdPlace) ?? null;
}

// 三位決定戦。置いていない大会では null。
export function thirdPlaceMatchOf(bracket) {
  const finalRound = bracket?.rounds[bracket.rounds.length - 1];
  return finalRound?.matches.find((m) => m.isThirdPlace) ?? null;
}

// ブラケット全体の勝者（決勝が確定していればそのwinnerId）を返す。
export function getChampionId(bracket) {
  const finalMatch = finalMatchOf(bracket);
  return finalMatch?.confirmed ? finalMatch.winnerId : null;
}

// 表の全欄が埋まったか（BYEを含め、すべての試合が確定済みか）。
// これが真になって初めて、運営が結果を確定できる。
export function allMatchesDecided(bracket) {
  if (!bracket) return false;
  return bracket.rounds.every((round) => round.matches.every((m) => m.confirmed));
}

// 決着している三位決定戦。置いていない・まだ終わっていない場合は null。
// null のときは準決勝の敗者2人が同率（従来どおりベスト4）として扱われる。
function decidedThirdPlace(bracket) {
  const m = thirdPlaceMatchOf(bracket);
  return m?.confirmed && m.winnerId ? m : null;
}

// シングルエリミネーションの最終順位を求める。
//
// 何回戦で負けたかで順位が決まる。決勝で負ければ2位、準決勝で負けた2人は同率3位、
// 準々決勝で負けた4人は同率5位…と、負けたラウンドが1つ前になるごとに枠が倍になる。
// 実際に何人参加したかではなく、BYEを含めた表の大きさ(bracketSize)を基準にする。
//
// 戻り値: [{ entrantId, rank }] を順位の昇順で。limit位までに収まるものだけ返す。
// entrantId は個人戦なら選手ID、チーム戦ならチームID。
export function finalStandings(bracket, limit = 16) {
  if (!bracket) return [];

  const standings = [];
  const champion = getChampionId(bracket);
  if (champion) standings.push({ entrantId: champion, rank: 1 });

  const third = decidedThirdPlace(bracket);
  const semiFinalIndex = bracket.totalRounds - 2;

  bracket.rounds.forEach((round, roundIndex) => {
    // そのラウンドで敗退した人の順位。決勝(最終ラウンド)の敗者が2位になる。
    const rank = bracket.bracketSize / 2 ** (roundIndex + 1) + 1;
    if (rank > limit) return;

    round.matches.forEach((m) => {
      // 三位決定戦とその材料（準決勝の敗者）は、負けた回戦では順位が決まらない
      if (m.isThirdPlace) return;
      if (third && roundIndex === semiFinalIndex) return;
      // BYEは対戦が成立していないので敗者がいない
      if (!m.confirmed || !m.loserId) return;
      standings.push({ entrantId: m.loserId, rank });
    });
  });

  // 三位決定戦を行った大会は、同率3位ではなく3位と4位に分かれる
  if (third) {
    standings.push({ entrantId: third.winnerId, rank: 3 });
    if (third.loserId) standings.push({ entrantId: third.loserId, rank: 4 });
  }

  return standings.sort((a, b) => a.rank - b.rank);
}
