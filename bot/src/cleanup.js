// 使い終わったチャンネルの片づけ（1時間に1回）。

import { rpc, existingTournaments } from './db.js';
import { discord } from './discord.js';
import { channelsOf, emptiedCategories, listChannels, tournamentIdOf } from './channels.js';

const UNKNOWN_CHANNEL = 10003; // Discordのエラー番号
// 1回に片づける大会の数。残りは次の回。1つで8つ消すので、外とやりとりできる50回に収まる数にする
const MAX_TOURNAMENTS = 2;
const HOUR = 60 * 60 * 1000;
const DISCORD_EPOCH = 1420070400000;

export async function cleanup(env, now) {
  const channels = [];
  for (const guild of await discord(env, 'GET', '/users/@me/guilds')) channels.push(...await listChannels(env, guild.id));

  // 終わって7日たった大会。チャンネルが全部消えたら済み（残れば次の回にやり直す）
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
  // 作っている途中のものを消さないよう、1時間たったものだけを見る
  const old = channels.filter((c) => now - (Number(BigInt(c.id) >> 22n) + DISCORD_EPOCH) > HOUR);
  const found = [...new Set(old.map((c) => tournamentIdOf(env, c)).filter(Boolean))];
  if (!found.length) return;
  const alive = await existingTournaments(env, found);
  for (const id of found.filter((x) => !alive.has(x)).slice(0, MAX_TOURNAMENTS)) {
    await removeAll(env, channels, channelsOf(env, old.concat(channels.filter((c) => c.type === 4)), id).map((c) => c.id));
  }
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
