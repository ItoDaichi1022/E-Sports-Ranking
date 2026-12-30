// 大会ごとのルール用チャンネル。
//
// ルールは大会を作るときに入力してもらい、ボットが投稿する。人の投稿を読むには特別な許可が
// 要るが、自分の投稿ならいつでも読める。文章はDiscordにだけ置く（Supabaseには入れない）。
// 大会のチャンネルと同じトピック（大会のURL）を付け、それを目印に探す・片づける。

import { discord, message, modal } from './discord.js';
import { siteUrl, rulesMessage } from './messages.js';

const VIEW_CHANNEL = 1 << 10;
const SEND_MESSAGES = 1 << 11;
const EMBED_LINKS = 1 << 14;
const READ_HISTORY = 1 << 16;

export const RULES_FIELD = {
  id: 'rules',
  label: 'ルール',
  description: 'ルール用チャンネルに載り、質問にはAIがこれを読んで答えます',
  style: 2, // 何行でも書ける欄
  max_length: 4000, // Discordの上限
  placeholder: '例: 切断したら、その試合をやり直します。\n使えるステージは…',
};

export const rulesModal = (t, text) => modal(`rules:${t.id}`, 'ルールを変える', [{ ...RULES_FIELD, value: text }]);

export const listChannels = (env, guildId) => discord(env, 'GET', `/guilds/${guildId}/channels`);

// その大会のためにボットが作ったチャンネル（大会用とルール用）
export const channelsOf = (env, channels, tournamentId) => channels.filter((c) => c.topic === siteUrl(env, tournamentId));

export const rulesChannelName = (t) => `ルール-${t.name}`.slice(0, 90);

export function createRulesChannel(env, i, t, category) {
  // 書き込めるのはボットだけにする。カテゴリに見える人の設定があるときは、
  // それを消してしまわないように、何も足さずに引き継ぐ
  const overwrites = category?.permission_overwrites?.length ? {} : {
    permission_overwrites: [
      { id: i.guild_id, type: 0, deny: String(SEND_MESSAGES) }, // @everyone はサーバーと同じID
      { id: i.application_id, type: 1, allow: String(VIEW_CHANNEL | SEND_MESSAGES | EMBED_LINKS | READ_HISTORY) },
    ],
  };
  return discord(env, 'POST', `/guilds/${i.guild_id}/channels`, {
    name: rulesChannelName(t), type: 0, parent_id: category?.id ?? null, topic: siteUrl(env, t.id), ...overwrites,
  });
}

export const postRules = (env, channelId, text) => discord(env, 'POST', `/channels/${channelId}/messages`, message(rulesMessage(text)));

// いまのルール。チャンネルが無ければ null。参加者が書き込める設定でも、ボットの投稿だけを信じる
export async function readTournamentRules(env, i, t, channels) {
  const channel = channelsOf(env, channels, t.id).find((c) => c.id !== t.discord?.channel_id);
  if (!channel) return null;
  const posts = await discord(env, 'GET', `/channels/${channel.id}/messages?limit=100`);
  const post = posts.find((p) => p.author.id === i.application_id);
  return { channelId: channel.id, postId: post?.id, text: post?.embeds[0]?.description ?? '' };
}

// ルールを書き換える。チャンネルや投稿が無ければ（消された、前からある大会）作る
export async function saveRules(env, i, t, text) {
  const channels = await listChannels(env, i.guild_id);
  const now = await readTournamentRules(env, i, t, channels);
  if (now?.postId) {
    await discord(env, 'PATCH', `/channels/${now.channelId}/messages/${now.postId}`, message(rulesMessage(text)));
    return now.channelId;
  }
  let channelId = now?.channelId;
  if (!channelId) {
    const parentId = channels.find((c) => c.id === t.discord.channel_id)?.parent_id;
    channelId = (await createRulesChannel(env, i, t, channels.find((c) => c.id === parentId))).id;
  }
  await postRules(env, channelId, text);
  return channelId;
}
