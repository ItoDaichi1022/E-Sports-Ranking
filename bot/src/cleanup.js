// 使い終わったチャンネルの片づけ（1時間に1回）。

import { rpc, existingTournaments } from './db.js';
import { discord } from './discord.js';
import { listChannels } from './rules.js';

const UNKNOWN_CHANNEL = 10003; // Discordのエラー番号
const MAX_CHANNELS = 5; // 1回に消す数。残りは次の回
const HOUR = 60 * 60 * 1000;
const DISCORD_EPOCH = 1420070400000;

export async function cleanup(env, now) {
  const made = await madeChannels(env);
  // 終わって7日たった大会。大会用とルール用の両方が消えたら済み（残れば次の回にやり直す）
  const due = (await rpc(env, 'bot_due_channel_deletions', {})).slice(0, MAX_CHANNELS);
  for (const { tournament_id: id, channel_id: channelId } of due) {
    const ids = new Set([channelId, ...made.filter((x) => x.id === id).map((x) => x.channelId)]);
    const removed = await Promise.all([...ids].map((c) => remove(env, c)));
    if (removed.every(Boolean)) await rpc(env, 'bot_channel_deleted', { p_tournament_id: id });
  }
  await removeOrphans(env, now, made);
}

// ボットが作ったチャンネル（トピックに大会のURLが入っている）と、その大会のID。
// 人が作ったチャンネルには、同じカテゴリの中でも触らない。
async function madeChannels(env) {
  const mark = `${env.SITE_URL}/tournaments/`;
  const found = [];
  for (const guild of await discord(env, 'GET', '/users/@me/guilds')) {
    for (const c of await listChannels(env, guild.id)) {
      const id = c.topic?.startsWith(mark) ? c.topic.slice(mark.length).match(/^([0-9a-f-]{36})\/$/)?.[1] : null;
      if (id) found.push({ id, channelId: c.id });
    }
  }
  return found;
}

// サイト側で大会が消されると、チャンネルだけが残る。その大会がもう無いチャンネルを消す
async function removeOrphans(env, now, made) {
  // 作っている途中のものを消さないよう、1時間たったものだけを見る
  const createdAt = (channelId) => Number(BigInt(channelId) >> 22n) + DISCORD_EPOCH;
  const found = made.filter((x) => now - createdAt(x.channelId) > HOUR);
  if (!found.length) return;
  const alive = await existingTournaments(env, found.map((x) => x.id));
  for (const x of found.filter(({ id }) => !alive.has(id)).slice(0, MAX_CHANNELS)) await remove(env, x.channelId);
}

// 消せたか、もう無ければ true
async function remove(env, channelId) {
  try {
    await discord(env, 'DELETE', `/channels/${channelId}`);
    return true;
  } catch (err) {
    if (err.code === UNKNOWN_CHANNEL) return true;
    console.error(err);
    return false;
  }
}
