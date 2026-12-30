// 対戦表の組み立てと、表から「いま誰の試合か」を読み取る処理。
//
// シード決めと表の組み立ては、サイトと同じコード（リポジトリ直下の js/）を使う。
// 書き写すと、片方だけ直したときに食い違うため。

import { createBracket } from '../../js/bracket.js';
import { computeRankings } from '../../js/ranking.js';
import { state } from '../../js/state.js';
import { loadRankingData, noticeKey, noticeTargets, ALWAYS, UserError } from './db.js';

// 締切時点のエントリーから { seeds, bracket } を作る。
// ランキングの上位から順にシードにし、載っていない人はエントリー順で後ろに並べる。
export async function buildBracket(env, t) {
  const data = await loadRankingData(env);

  // サイトの計算は js/state.js の入れ物も見るので、そこに入れてから呼ぶ。
  // ここから計算の終わりまで await を挟まないこと（同時に動く別の処理と混ざる）
  Object.assign(state, {
    players: t.entrants.map((e) => ({ id: e.id, currentName: e.name })),
    tournaments: data.tournaments.map((x) => ({
      id: x.id,
      matchType: x.match_type,
      rankingOptIn: x.ranking_opt_in,
      streamUrl: x.stream_url,
      weight: x.weight,
      entrantCount: x.tournament_entries[0].count,
    })),
    matches: data.matches.map((m) => ({
      id: m.id, tournamentId: m.tournament_id, winnerId: m.winner_id, loserId: m.loser_id,
    })),
  });
  const rank = new Map(computeRankings(state).map((r) => [r.id, r.rank]));

  const order = (id) => rank.get(id) ?? Number.MAX_SAFE_INTEGER;
  const seeds = t.entrants.map((e) => e.id).sort((a, b) => order(a) - order(b));
  return { seeds, bracket: createBracket(t.id, seeds, { thirdPlace: t.third_place_match }) };
}

export function roundLabel(bracket, index) {
  const fromEnd = bracket.rounds.length - index;
  return { 1: '決勝', 2: '準決勝', 3: '準々決勝' }[fromEnd] ?? `${index + 1}回戦`;
}

export const roundIndexOf = (bracket, match) => bracket.rounds.findIndex((r) => r.matches.includes(match));

export function matchLabel(bracket, match) {
  if (match.isThirdPlace) return '3位決定戦';
  return roundLabel(bracket, roundIndexOf(bracket, match));
}

export function findMatch(bracket, matchId) {
  return bracket?.rounds.flatMap((r) => r.matches).find((m) => m.id === matchId) ?? null;
}

// まだ終わっていない、相手のそろった試合
export function openMatches(bracket, roundIndex) {
  return bracket.rounds[roundIndex].matches.filter((m) => !m.confirmed && m.player1Id && m.player2Id);
}

// 必要な勝ち数。決勝だけ final_best_of（3位決定戦はふだんと同じ）
export function winsNeeded(t, match) {
  const final = t.bracket.rounds.at(-1).matches.includes(match) && !match.isThirdPlace;
  return ((final ? t.final_best_of : t.best_of) + 1) / 2;
}

// 次に始められる回戦の番号。前の回戦が残っている・もう無いときは null
export function nextRound(t) {
  if (t.status !== 'running' || !t.bracket) return null;
  const started = new Set(t.rounds.filter((r) => r.started_at).map((r) => r.round_index));
  const index = t.bracket.rounds.findIndex((r, i) => !started.has(i) && r.matches.some((m) => !m.confirmed));
  if (index === -1) return null;
  const ready = t.bracket.rounds[index].matches.every((m) => m.confirmed || (m.player1Id && m.player2Id));
  return ready ? index : null;
}

// 回戦を始める前に決めてある配信台の試合。本人たちに知らせた記録（bot_notices）がそのまま目印になる
export const chosenStream = (t, index) => openMatches(t.bracket, index)
  .find((m) => t.notices.has(noticeKey('stream', m.id, ALWAYS))) ?? null;

// 試合の部屋（スレッド）のIDと、入力されたルームID（rooms.js が残す）
export const pairKey = (m) => `${m.id}:${m.player1Id}:${m.player2Id}`;
export const threadOf = (t, m) => noticeTargets(t, 'thread_id', pairKey(m))[0] ?? null;
export const roomIdOf = (t, m) => noticeTargets(t, 'room', m.id)[0] ?? '';

// 1回戦がまだ始まっていないか（組み合わせを変えられるのはこの間だけ）
export const firstRoundOpen = (t) => t.status === 'running' && !t.rounds.some((r) => r.started_at);

// 運営が結果を入れられる試合。新しい回戦から並べる
export function fixableMatches(t) {
  const started = new Set(t.rounds.filter((r) => r.started_at).map((r) => r.round_index));
  return (t.bracket?.rounds ?? []).flatMap((r, i) => r.matches.filter((m) => !m.isBye
    && m.player1Id && m.player2Id && (m.confirmed || started.has(i)))).reverse();
}

export function allDecided(t) {
  return t.status === 'running' && t.bracket.rounds.every((r) => r.matches.every((m) => m.confirmed));
}

// 押した人が、いま対戦している試合。{ match, me, opponent }
// matchId は、押したボタンの試合（前の回戦の部屋に残ったボタンで、次の試合を報告させないため）
export function currentMatch(t, discordId, matchId) {
  const me = t?.entrants.find((e) => e.discordId === discordId);
  if (!me) throw new UserError('この大会の参加者ではありません。');
  for (const { round_index: index, started_at: startedAt } of t.rounds) {
    const match = startedAt && t.bracket
      && openMatches(t.bracket, index).find((m) => m.player1Id === me.id || m.player2Id === me.id);
    if (match && (!matchId || match.id === matchId)) {
      const opponentId = match.player1Id === me.id ? match.player2Id : match.player1Id;
      return { match, me, opponent: t.entrants.find((e) => e.id === opponentId) };
    }
  }
  throw new UserError('いま対戦中の試合がありません。結果が入力済みか、次の回戦がまだ始まっていません。');
}
