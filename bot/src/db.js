// Supabaseとのやりとり。
//
// 書き込みは必ず bot_ で始まる関数（supabase/migration-028〜030.sql）を通す。
// この鍵はRLSを素通りするので、テーブルへ直接書くと確認が一切かからない。

// そのままDiscordに出してよいエラー（関数が返す日本語の文）
export class UserError extends Error {
  constructor(message, code = null) {
    super(message);
    this.code = code;
  }
}

async function request(env, path, init = {}) {
  const key = env.SUPABASE_SECRET_KEY;
  const headers = { apikey: key, 'Content-Type': 'application/json' };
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
    `players?discord_id=eq.${encodeURIComponent(discordId)}&select=id,display_name`);
  return rows[0] ?? null;
}

// 大会と、いまのエントリー数・Discordのつながり。無ければ null
export async function findTournament(env, id) {
  const rows = await request(env, `tournaments?id=eq.${encodeURIComponent(id)}`
    + '&select=id,name,date,entry_deadline,capacity,status,stream_url,best_of,final_best_of,'
    + 'tournament_entries(count),discord_tournaments(channel_id,entry_message_id),'
    + 'creator:players!tournaments_created_by_fkey(discord_id)');
  if (!rows[0]) return null;
  const { tournament_entries: entries, discord_tournaments: discord, creator, ...tournament } = rows[0];
  return {
    ...tournament, entryCount: entries[0].count, discord, organizerDiscordId: creator?.discord_id ?? null,
  };
}
