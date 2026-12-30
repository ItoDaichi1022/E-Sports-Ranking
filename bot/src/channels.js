// 大会ごとのカテゴリとチャンネル。
//
// 1つの大会につき、カテゴリ1つと、その中に大会用・ルール用のチャンネルを作る。
// チャンネルはトピック（大会のURL）、カテゴリは名前の先頭の印で、ボットが作ったものだと見分ける。

import { discord } from './discord.js';
import { siteUrl } from './messages.js';

const MARK = '🏆 '; // カテゴリにはトピックを付けられないので、名前に印を付ける

export const channelName = (t) => t.name.slice(0, 90);
export const rulesChannelName = (t) => `ルール-${t.name}`.slice(0, 90);
export const categoryName = (t) => `${MARK}${t.name}`.slice(0, 90);

export const listChannels = (env, guildId) => discord(env, 'GET', `/guilds/${guildId}/channels`);

export const createCategory = (env, guildId, t) => discord(env, 'POST', `/guilds/${guildId}/channels`,
  { name: categoryName(t), type: 4 });

// その大会のためにボットが作ったチャンネル（大会用とルール用）
export const channelsOf = (env, channels, tournamentId) => channels.filter((c) => c.topic === siteUrl(env, tournamentId));

// 渡したチャンネルが入っている、ボットが作ったカテゴリ
export function categoriesOf(channels, ids) {
  const parents = new Set(channels.filter((c) => ids.includes(c.id)).map((c) => c.parent_id));
  return channels.filter((c) => c.type === 4 && parents.has(c.id) && c.name.startsWith(MARK));
}

// そのうち、渡したチャンネルを消すと空になるもの。人が足したチャンネルがあれば残す
export const emptiedCategories = (channels, ids) => categoriesOf(channels, ids)
  .filter((category) => channels.every((c) => c.parent_id !== category.id || ids.includes(c.id)));
