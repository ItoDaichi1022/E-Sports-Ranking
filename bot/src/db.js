// Supabaseとのやりとり。
//
// 書き込みは必ず bot_ で始まる関数（supabase/migration-028〜030.sql）を通す。
// この鍵はRLSを素通りするので、テーブルへ直接書くと確認が一切かからない。
// 例外は、ボットだけが使う案内の記録（bot_notices）。

// そのままDiscordに出してよいエラー（関数が返す日本語の文）
export class UserError extends Error {
  constructor(message, code = null) {
    super(message);
    this.code = code;
  }
}

async function request(env, path, { prefer, ...init } = {}) {
  const key = env.SUPABASE_SECRET_KEY;
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (prefer) headers.Prefer = prefer;
  // 以前の形式（JWT）の鍵だけは Authorization も要る。sb_secret_ の鍵は apikey だけでよい
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;

  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    ...init, headers, signal: AbortSignal.timeout(8000),
  });
  const text = await res.text();
  if (res.ok) return text ? JSON.parse(text) : null;

  let body = {};
  try { body = JSON.parse(text); } catch { /* JSONでない返事は下でまとめて扱う */ }
  // 関数の raise exception は日本語。それ以外（英語の内部エラー）は利用者に見せない
  if (/[ぁ-んァ-ヶ一-龠]/.test(body.message ?? '')) throw new UserError(body.message, body.code);
  throw new Error(`Supabase ${res.status} ${path.split('?')[0]}: ${text.slice(0, 300)}`);
}

export function rpc(env, name, args) {
  return request(env, `rpc/${name}`, { method: 'POST', body: JSON.stringify(args) });
}

// 鍵が正しいかを、何も変えない読み取りで確かめる（ボット専用の表なので、公開用の鍵では読めない）
export function checkConnection(env) {
  return request(env, 'discord_tournaments?select=tournament_id&limit=1');
}

export async function findPlayer(env, discordId) {
  const rows = await request(env,
    `players?discord_id=eq.${encodeURIComponent(discordId)}&select=id,display_name,reading`);
  return rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// 大会の読み込み。参加者・運営・対戦表・送った通知まで、進行に要るものを1回で読む
// ---------------------------------------------------------------------------

const TOURNAMENT_COLUMNS = 'id,name,date,entry_deadline,capacity,status,stream_url,best_of,final_best_of,'
  + 'third_place_match,ranking_opt_in,finished_at,brackets(data),bot_notices(kind,target,base_at,sent_at),'
  + 'tournament_entries(player_id,placement,entered_at,players(display_name,discord_id)),'
  + 'tournament_organizers(player_id,players(display_name,discord_id)),'
  + 'tournament_rounds(round_index,streamed_match_ids,started_at,started_by),'
  + 'walkover_requests(id,match_id,requester_id,created_at,resolved_at),'
  + 'bot_entry_blocks(player_id,players!bot_entry_blocks_player_id_fkey(display_name)),'
  + 'creator:players!tournaments_created_by_fkey(id,discord_id)';
const LINK_COLUMNS = '(channel_id,entry_message_id,channel_deleted_at)';

function toTournament(row) {
  const {
    brackets, bot_notices: notices, tournament_entries: entries, tournament_organizers: organizers,
    tournament_rounds: rounds, walkover_requests: walkovers, bot_entry_blocks: blocks,
    discord_tournaments: link, creator, ...rest
  } = row;
  return {
    ...rest,
    discord: link,
    organizerDiscordId: creator?.discord_id ?? null,
    creatorId: creator?.id ?? null,
    organizers: organizers.map((o) => ({
      id: o.player_id, name: o.players.display_name, discordId: o.players.discord_id,
    })),
    // 運営が外して、再エントリーも断った人
    blocked: blocks.map((x) => ({ id: x.player_id, name: x.players.display_name })),
    // エントリーした順
    entrants: entries
      .sort((a, b) => (a.entered_at < b.entered_at ? -1 : 1))
      .map((e) => ({
        id: e.player_id, name: e.players.display_name, discordId: e.players.discord_id, placement: e.placement,
      })),
    bracket: brackets?.data ?? null,
    rounds,
    walkovers: walkovers.filter((x) => !x.resolved_at),
    notices: new Set(notices.map((n) => noticeKey(n.kind, n.target, n.base_at))),
    sentAt: new Map(notices.map((n) => [noticeKey(n.kind, n.target, n.base_at), n.sent_at])),
  };
}

export const ALWAYS = '-infinity'; // 大会で1度きりの案内（やり直しの基準になる時刻が無い）
export const noticeKey = (kind, target, baseAt) => `${kind}|${target}|${baseAt}`;

// その種類の案内の target のうち「prefix:〜」の形のものの、〜の部分
export function noticeTargets(t, kind, prefix) {
  const start = `${kind}|${prefix}:`;
  return [...t.notices].filter((key) => key.startsWith(start)).map((key) => key.slice(start.length, key.lastIndexOf('|')));
}

// 無ければ null
export async function findTournament(env, id) {
  const rows = await request(env, `tournaments?id=eq.${encodeURIComponent(id)}`
    + `&select=${TOURNAMENT_COLUMNS},discord_tournaments${LINK_COLUMNS}`);
  return rows[0] ? toTournament(rows[0]) : null;
}

// 定期処理で見る大会: 募集中・進行中と、終わって1日以内（結果の発表がまだかもしれない）
export async function activeTournaments(env, now) {
  const since = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  const rows = await request(env, `tournaments?select=${TOURNAMENT_COLUMNS},discord_tournaments!inner${LINK_COLUMNS}`
    + '&discord_tournaments.channel_deleted_at=is.null'
    + `&or=(status.in.(recruiting,running),and(status.eq.finished,finished_at.gte.${since}))&order=date`);
  return rows.map(toTournament);
}

// 送れなかった通知の記録を消し、次の定期処理で送り直せるようにする
export function releaseNotice(env, tournamentId, kind, target, baseAt) {
  const eq = (v) => `eq.${encodeURIComponent(v)}`;
  return request(env, `bot_notices?tournament_id=${eq(tournamentId)}&kind=${eq(kind)}`
    + `&target=${eq(target)}&base_at=${eq(baseAt)}`, { method: 'DELETE' });
}

// その種類の、古くなった記録を消す
export function forgetNotices(env, tournamentId, kind, before) {
  return request(env, `bot_notices?tournament_id=eq.${tournamentId}&kind=eq.${kind}&sent_at=lt.${before.toISOString()}`,
    { method: 'DELETE' });
}

// 案内の記録をまとめて入れる（1回のやりとりで済む）。新しく入った target だけを返す
export async function addNotices(env, tournamentId, kind, targets, baseAt) {
  const rows = await request(env, 'bot_notices?on_conflict=tournament_id,kind,target,base_at&select=target', {
    method: 'POST',
    prefer: 'resolution=ignore-duplicates,return=representation',
    body: JSON.stringify(targets.map((target) => ({ tournament_id: tournamentId, kind, target, base_at: baseAt }))),
  });
  return rows.map((x) => x.target);
}

// ランキングの計算に使う、終わった大会とその試合（不戦勝を除く）
export async function loadRankingData(env) {
  const [tournaments, matches] = await Promise.all([
    allRows(env, 'tournaments?select=id,match_type,ranking_opt_in,status,weight,tournament_entries(count)&status=eq.finished'),
    allRows(env, 'matches?select=id,tournament_id,winner_id,loser_id,score,tournaments!inner()'
      + '&tournaments.status=eq.finished&winner_id=not.is.null&score=not.is.null'),
  ]);
  return { tournaments, matches };
}

// Supabaseが1回に返すのは1000行まで。超えるぶんは続きを読む
async function allRows(env, path) {
  const rows = [];
  for (;;) {
    const page = await request(env, `${path}&order=id&limit=1000&offset=${rows.length}`);
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}

// 渡した大会IDのうち、いまもある大会
export async function existingTournaments(env, ids) {
  const rows = await request(env, `tournaments?id=in.(${ids.join(',')})&select=id`);
  return new Set(rows.map((r) => r.id));
}
