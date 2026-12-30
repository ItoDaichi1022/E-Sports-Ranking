// 使い終わったチャンネルの片づけ（1時間に1回）。

import { rpc, existingTournaments } from './db.js';
import { discord } from './discord.js';

const UNKNOWN_CHANNEL = 10003; // Discordのエラー番号
const MAX_CHANNELS = 5; // 1回に消す数。残りは次の回
const HOUR = 60 * 60 * 1000;
const DISCORD_EPOCH = 1420070400000;

export async function cleanup(env, now) {
  // 終わって7日たった大会
  const due = (await rpc(env, 'bot_due_channel_deletions', {})).slice(0, MAX_CHANNELS);
  for (const { tournament_id: id, channel_id: channelId } of due) {
    if (await remove(env, channelId)) await rpc(env, 'bot_channel_deleted', { p_tournament_id: id });
  }
  await removeOrphans(env, now);
}

// サイト側で大会が消されると、チャンネルだけが残る。ボットが作ったもの（トピックに
// 大会のURLが入っている）で、その大会がもう無いチャンネルだけを消す。
// 人が作ったチャンネルには、同じカテゴリの中でも触らない。
async function removeOrphans(env, now) {
  const mark = `${env.SITE_URL}/tournaments/`;
  const found = [];
  for (const guild of await discord(env, 'GET', '/users/@me/guilds')) {
    for (const c of await discord(env, 'GET', `/guilds/${guild.id}/channels`)) {
      const id = c.topic?.startsWith(mark) ? c.topic.slice(mark.length).match(/^([0-9a-f-]{36})\/$/)?.[1] : null;
      // 作っている途中のものを消さないよう、1時間たったものだけを見る
      const createdAt = Number(BigInt(c.id) >> 22n) + DISCORD_EPOCH;
      if (id && now - createdAt > HOUR) found.push({ id, channelId: c.id });
    }
  }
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
