// ランキング。いまの順位を計算して持っておく場所と、順位表のページ（/ranking/）。
//
// 順位はどこにも保存せず、終わった大会の試合を読んで、開いた人のブラウザで計算する。
// 大会が終われば、次に開いた人からそのまま新しい順位になる（計算は js/ranking.js、
// 対象の条件は js/rankingEligibility.js）。
//
// 試合を読むのは、順位を出す画面（順位表・選手ページ・マイページ）を開いたときだけ。

import { state, isBannedPlayer } from './state.js';
import { avatarHtml, createSearchRunner, escapeHtml, tournamentWhenText } from './util.js';
import {
  computeCurrentRankings, rankChangeInfo, rankedMatchCounts, RANKING_CONFIG,
} from './ranking.js';
import { isRankedTournament } from './rankingEligibility.js';
import { topAchievements } from './playerStats.js';
import { characterRowArtHtml } from './characters.js';
import { pathFor } from './router.js';
import { auth } from './auth.js';
import * as db from './db.js';

// ---- いまの順位 ----

// 同じ順位を使い回す長さ。終わった大会の結果が直されたときは、これを過ぎてから開くと直る。
const FRESH_MS = 60 * 1000;

let current = null; // { key, at, rankings, tournaments, byId, counts }
let loading = null;

// 計算に効くものが変わったかを見分ける印（大会が終わった・外された・選手が停止された）
function currentKey() {
  return [
    ...state.tournaments.filter(isRankedTournament).map((t) => `${t.id}:${t.finishedAt}`),
    ...state.players.filter(isBannedPlayer).map((p) => p.id),
  ].join();
}

async function calculate(key) {
  // 対象の大会がまだ無ければ、読みに行くまでもない
  const matches = state.tournaments.some(isRankedTournament) ? await db.loadRankingMatches() : [];
  const material = { ...state, matches };
  const { rankings, tournaments } = computeCurrentRankings(material);
  current = {
    key,
    at: Date.now(),
    rankings,
    tournaments,
    byId: new Map(rankings.map((r) => [r.id, r])),
    counts: rankedMatchCounts(material),
  };
}

// いまの順位を用意する。大会の一覧がまだ届いていないうちは何もしない
// （届いたら画面がもう一度描かれ、ここへ戻ってくる）。
export async function ensureRanking() {
  if (!db.hasLoadedOnce()) return;
  const key = currentKey();
  if (current?.key === key && Date.now() - current.at < FRESH_MS) return;
  loading ??= calculate(key).finally(() => { loading = null; });
  await loading;
}

// その選手の順位。まだ計算していなければ undefined、順位が付いていなければ null。
export function rankEntryOf(playerId) {
  return current ? current.byId.get(playerId) ?? null : undefined;
}

// 順位が付くまで、あと何試合か
function matchesLeft(playerId) {
  return Math.max(0, RANKING_CONFIG.minMatches - (current.counts.get(playerId) ?? 0));
}

function changeHtml(entry) {
  if (entry.previousRank === undefined) return '';
  const { label, className } = rankChangeInfo(entry.previousRank, entry.rank);
  return `<span class="rank-change ${className}">${label}</span>`;
}

// ---- 選手ページ・マイページの順位の欄（.player-rank の中身）----

function playerRankText(player, failed) {
  if (failed) return ['—', '順位を読み込めませんでした'];
  if (isBannedPlayer(player)) return ['—', 'ランキングの対象外です'];
  const entry = rankEntryOf(player.id);
  if (entry === undefined) return ['…', '順位を確認しています'];
  if (entry) {
    return [`${entry.rank}<span class="rank-unit">位</span>`, `スコア ${entry.score.toFixed(1)} ${changeHtml(entry)}`];
  }
  return ['—', `あと${matchesLeft(player.id)}試合で順位が付きます`];
}

export function playerRankHtml(player, failed = false) {
  const [value, note] = playerRankText(player, failed);
  return `<span class="player-rank-value">${value}</span>
    <span class="player-rank-note">${note}</span>`;
}

// 先に描いた画面へ、計算できた順位を入れる。試合を読むのを待たずにページを出すため。
export async function fillPlayerRank(rootEl, player) {
  const el = rootEl.querySelector('.player-rank');
  let failed = false;
  try {
    await ensureRanking();
  } catch (err) {
    console.error('順位を計算できませんでした', err);
    failed = true;
  }
  // 待っているあいだに描き直されていたら、古いほうの欄に書くだけなので害はない
  if (el) el.innerHTML = playerRankHtml(player, failed);
}

// ---- 順位表のページ ----

const $ = (id) => document.getElementById(id);
const ownEl = $('ranking-own');
const searchInput = $('ranking-search-input');
const listEl = $('ranking-list');
const moreBtn = $('ranking-more-btn');
const periodEl = $('ranking-period');

// 一度に並べる人数。名前とアイコンは、並べる人の分だけ取りに行く。
const PAGE_SIZE = 50;
let shown = PAGE_SIZE;
let placements = {}; // 全大会の成績（「最高」の欄に使う）
let placementsFor = null; // その成績を読んだときの current。順位が新しくなったら読み直す
let search = { status: 'idle' }; // idle / loading / done（ids を持つ） / error（message を持つ）

function rowHtml(entry) {
  const player = state.players.find((p) => p.id === entry.id);
  const name = player?.currentName ?? '…';
  const best = topAchievements(entry.id, null, 1, placements)[0];
  const sub = [
    `${entry.wins}勝${entry.losses}敗`,
    `${entry.tournamentsPlayed}大会`,
    best ? `最高 ${best.label}` : '',
  ].filter(Boolean).map((text) => `<span>${escapeHtml(text)}</span>`).join('');
  const own = entry.id === auth.player?.id ? ' own-row' : '';
  return `
    <tr class="rank-${entry.rank}${own}" data-player="${escapeHtml(entry.id)}">
      <td class="rank-cell">${entry.rank}${changeHtml(entry)}</td>
      <td class="has-row-art">${characterRowArtHtml(player?.mainCharacters)}
        <a class="ranking-player" href="${pathFor('player', entry.id)}">
          ${avatarHtml(player ?? { currentName: name }, 'sm')}
          <span class="ranking-player-text">
            <span class="ranking-player-name">${escapeHtml(name)}</span>
            <span class="ranking-player-sub">${sub}</span>
          </span>
        </a>
      </td>
      <td class="ranking-score">${entry.score.toFixed(1)}</td>
    </tr>`;
}

// いま並べる人。検索中は、名前が当たった人だけ
function visibleRows() {
  if (search.status === 'done') return current.rankings.filter((r) => search.ids.has(r.id));
  return current.rankings.slice(0, shown);
}

function drawOwn() {
  const player = auth.player;
  ownEl.hidden = !player || isBannedPlayer(player);
  if (ownEl.hidden) return;
  const entry = rankEntryOf(player.id);
  ownEl.innerHTML = entry
    ? `<span>あなたは <strong>${entry.rank}位</strong>（スコア ${entry.score.toFixed(1)}）です</span>
       <button type="button" class="btn-secondary">自分の順位を見る</button>`
    : `<span>あなたは、あと${matchesLeft(player.id)}試合で順位が付きます</span>`;
}

function draw() {
  const { rankings, tournaments } = current;
  drawOwn();

  // 対象の期間と大会。規約 第7条で、サイトに出すと約束しているもの。
  const latest = tournaments[0];
  periodEl.textContent = latest
    ? `全期間の${tournaments.length}大会が対象です。最後に入った大会は「${latest.name}」（${tournamentWhenText(latest.date) || '日付なし'}）です。`
    : '対象の期間は、全期間です。';

  moreBtn.hidden = search.status !== 'idle' || shown >= rankings.length;
  if (search.status === 'loading') {
    listEl.innerHTML = '<p class="status-line loading">選手を検索しています...</p>';
    return;
  }
  if (search.status === 'error') {
    listEl.innerHTML = `<p class="empty-hint">${escapeHtml(search.message)}</p>`;
    return;
  }

  const rows = visibleRows();
  if (rows.length === 0) {
    listEl.innerHTML = `<p class="empty-hint">${search.status === 'done'
      ? 'この名前で、順位が付いている選手はいませんでした。'
      : '順位が付いた選手は、まだいません。大会が終わると、ここに並びます。'}</p>`;
    return;
  }
  listEl.innerHTML = `
    <div class="table-scroll">
      <table class="ranking-table">
        <thead><tr><th>順位</th><th>選手</th><th>スコア</th></tr></thead>
        <tbody>${rows.map(rowHtml).join('')}</tbody>
      </table>
    </div>`;
}

async function drawWithNames() {
  await db.ensurePlayers(visibleRows().map((r) => r.id));
  draw();
}

const failed = (err) => {
  console.error('ランキングを表示できませんでした', err);
  listEl.innerHTML = `<p class="empty-hint">${escapeHtml(err.message)}</p>`;
};

export async function renderRankingPage() {
  if (!current) listEl.innerHTML = '<p class="status-line loading">順位を計算しています...</p>';
  try {
    await ensureRanking();
    if (!current) return;
    if (placementsFor !== current) {
      const latest = current;
      if (latest.rankings.length > 0) placements = await db.loadAllPlacements();
      placementsFor = latest;
    }
    await drawWithNames();
  } catch (err) {
    failed(err);
  }
}

const runSearch = createSearchRunner({
  search: (q) => db.searchPlayers(q),
  onStart: () => { search = { status: 'loading' }; if (current) draw(); },
  onEmpty: () => { search = { status: 'idle' }; if (current) drawWithNames().catch(failed); },
  onResult: ({ players }) => {
    search = { status: 'done', ids: new Set(players.map((p) => p.id)) };
    if (current) draw();
  },
  onError: (err) => { search = { status: 'error', message: err.message }; if (current) draw(); },
});
searchInput.addEventListener('input', () => runSearch(searchInput.value));

moreBtn.addEventListener('click', () => {
  shown += PAGE_SIZE;
  drawWithNames().catch(failed);
});

// 自分の順位まで動く。まだ並べていない人なら、そこまで並べてから動く。
ownEl.addEventListener('click', async (e) => {
  if (!e.target.closest('button')) return;
  const index = current.rankings.findIndex((r) => r.id === auth.player?.id);
  if (index === -1) return;
  searchInput.value = '';
  runSearch('');
  shown = Math.max(shown, Math.ceil((index + 1) / PAGE_SIZE) * PAGE_SIZE);
  try {
    await drawWithNames();
    listEl.querySelector('.own-row')?.scrollIntoView({ block: 'center' });
  } catch (err) {
    failed(err);
  }
});
