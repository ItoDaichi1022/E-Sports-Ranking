// 募集と結果の投稿。「大会掲示板」（server.js）に出す。無いサーバーでは、「大会を作る」を押したチャンネルに出す。
//
// 大会のチャンネルは大会に出る人のためのもので、終わると消える。サーバーのほかの人が
// 大会に気づけるように、こちらにも出しておく。こちらの投稿は消さない。
// 投稿の場所は、案内の記録（bot_notices）に「チャンネルのID:投稿のID」の形で残す。
// kind は lobby（募集）と lobby_result（結果）。lobby_done は、結果を2度出さないための印。

import { addNotices, releaseNotice, rpc, noticeKey, ALWAYS } from './db.js';
import { discord, message } from './discord.js';
import { findPlaces } from './channels.js';
import { isOpen, lobbyMessage, lobbyResultMessage, lobbyGoneMessage } from './messages.js';

const UNKNOWN_CHANNEL = 10003; // Discordのエラー番号

const postsOf = (t, kind) => [...t.notices].filter((key) => key.startsWith(`${kind}|`))
  .map((key) => key.split('|')[1].split(':'));

async function post(env, t, channelId, kind, payload) {
  const { id } = await discord(env, 'POST', `/channels/${channelId}/messages`, message(payload));
  await addNotices(env, t.id, kind, [`${channelId}:${id}`], ALWAYS);
}

export const openLobby = async (env, t, channelId) => post(env, t, channelId, 'lobby', lobbyMessage(env, t, await findPlaces(env, t)));

// 終わった大会の結果を出す。出したら true
export async function announceInLobby(env, t) {
  const [lobby] = postsOf(t, 'lobby');
  if (!lobby || t.notices.has(noticeKey('lobby_done', '', ALWAYS))) return false;
  if (!await rpc(env, 'bot_claim_notice', { p_tournament_id: t.id, p_kind: 'lobby_done' })) return false;
  try {
    await post(env, t, lobby[0], 'lobby_result', lobbyResultMessage(env, t));
  } catch (err) {
    // チャンネルが手で消されていたら、送り直しても届かないのであきらめる
    if (err.code !== UNKNOWN_CHANNEL) await releaseNotice(env, t.id, 'lobby_done', '', ALWAYS);
    throw err;
  }
  return true;
}

// 出してある投稿を今の状態に直す。飾りなので、失敗しても大会は止めない
export async function refreshLobby(env, t) {
  try {
    const at = isOpen(t) ? await findPlaces(env, t) : null;
    await rewrite(env, t, { lobby: () => lobbyMessage(env, t, at), lobby_result: lobbyResultMessage });
  } catch (err) {
    console.error(t.id, err);
  }
}
// 大会が消えたとき。t は消す前のもの
export const closeLobby = (env, t) => rewrite(env, t, { lobby: lobbyGoneMessage, lobby_result: lobbyGoneMessage });

async function rewrite(env, t, builders) {
  await Promise.all(Object.entries(builders).flatMap(([kind, build]) => postsOf(t, kind)
    .map(([channelId, id]) => discord(env, 'PATCH', `/channels/${channelId}/messages/${id}`, message(build(env, t)))
      .catch((err) => console.error(t.id, err)))));
}
