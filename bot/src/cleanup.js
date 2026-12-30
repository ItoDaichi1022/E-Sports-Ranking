// 使い終わったチャンネルの片づけ（1時間に1回）。

import { rpc, existingTournaments } from './db.js';
import { discord } from './discord.js';
import {
  channelsOf, emptiedCategories, listChannels, memberRoleOf, tournamentIdOf,
} from './channels.js';

const GONE = [10003, 10011]; // Discordのエラー番号（チャンネル・ロールがもう無い）
// 1回に片づける大会の数。残りは次の回。1つで10個消すので、外とやりとりできる50回に収まる数にする
const MAX_TOURNAMENTS = 2;
const HOUR = 60 * 60 * 1000;
const DISCORD_EPOCH = 1420070400000;

export async function cleanup(env, now) {
  const channels = [];
  for (const guild of await discord(env, 'GET', '/users/@me/guilds')) {
    channels.push(...(await listChannels(env, guild.id)).map((c) => ({ ...c, guild_id: guild.id })));
  }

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

// チャンネルと参加者のロールを消し、空になったカテゴリも消す。全部消えたら true
async function removeAll(env, channels, ids) {
  // ロールのIDはチャンネルのトピックにあるので、ロールを先に消す
  const mine = channels.filter((c) => ids.includes(c.id));
  const roleId = memberRoleOf(mine);
  if (roleId && !await remove(env, `/guilds/${mine[0].guild_id}/roles/${roleId}`)) return false;
  const removed = await Promise.all(ids.map((id) => remove(env, `/channels/${id}`)));
  if (!removed.every(Boolean)) return false;
  for (const category of emptiedCategories(channels, ids)) await remove(env, `/channels/${category.id}`);
  return true;
}

// 消せたか、もう無ければ true
async function remove(env, path) {
  try {
    await discord(env, 'DELETE', path);
    return true;
  } catch (err) {
    if (GONE.includes(err.code)) return true;
    console.error(err);
    return false;
  }
}
