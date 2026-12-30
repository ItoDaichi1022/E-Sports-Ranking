// 使い終わったチャンネルの片づけ（1時間に1回）。

import { rpc, existingTournaments } from './db.js';
import { discord } from './discord.js';
import { channelsOf, emptiedCategories, listChannels } from './channels.js';

const UNKNOWN_CHANNEL = 10003; // Discordのエラー番号
const MAX_TOURNAMENTS = 5; // 1回に片づける大会の数。残りは次の回
const HOUR = 60 * 60 * 1000;
const DISCORD_EPOCH = 1420070400000;

export async function cleanup(env, now) {
  const channels = [];
  for (const guild of await discord(env, 'GET', '/users/@me/guilds')) channels.push(...await listChannels(env, guild.id));

  // 終わって7日たった大会。大会用とルール用の両方が消えたら済み（残れば次の回にやり直す）
  const due = (await rpc(env, 'bot_due_channel_deletions', {})).slice(0, MAX_TOURNAMENTS);
  for (const { tournament_id: id, channel_id: channelId } of due) {
    const ids = [...new Set([channelId, ...channelsOf(env, channels, id).map((c) => c.id)])];
    if (await removeAll(env, channels, ids)) await rpc(env, 'bot_channel_deleted', { p_tournament_id: id });
  }
  await removeOrphans(env, now, channels);
}

// サイト側で大会が消されると、チャンネルだけが残る。ボットが作ったもの（トピックに
// 大会のURLが入っている）で、その大会がもう無いチャンネルだけを消す。
// 人が作ったチャンネルには、同じカテゴリの中でも触らない。
async function removeOrphans(env, now, channels) {
  const mark = `${env.SITE_URL}/tournaments/`;
  const found = new Map(); // 大会のID → チャンネルのID
  for (const c of channels) {
    const id = c.topic?.startsWith(mark) ? c.topic.slice(mark.length).match(/^([0-9a-f-]{36})\/$/)?.[1] : null;
    // 作っている途中のものを消さないよう、1時間たったものだけを見る
    const createdAt = Number(BigInt(c.id) >> 22n) + DISCORD_EPOCH;
    if (id && now - createdAt > HOUR) found.set(id, [...(found.get(id) ?? []), c.id]);
  }
  if (!found.size) return;
  const alive = await existingTournaments(env, [...found.keys()]);
  const orphans = [...found].filter(([id]) => !alive.has(id)).slice(0, MAX_TOURNAMENTS);
  for (const [, ids] of orphans) await removeAll(env, channels, ids);
}

// チャンネルを消し、空になったカテゴリも消す。チャンネルが全部消えたら true
async function removeAll(env, channels, ids) {
  const removed = await Promise.all(ids.map((id) => remove(env, id)));
  if (!removed.every(Boolean)) return false;
  for (const category of emptiedCategories(channels, ids)) await remove(env, category.id);
  return true;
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
