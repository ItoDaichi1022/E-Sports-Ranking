// 大会ごとのルール用チャンネル。
//
// ルールは大会を作るときに入力してもらい、ボットが投稿する。人の投稿を読むには特別な許可が
// 要るが、自分の投稿ならいつでも読める。文章はDiscordにだけ置く（Supabaseには入れない）。

import { discord, message, modal } from './discord.js';
import { rulesMessage } from './messages.js';
import { createChannel, listChannels, rolesOf } from './channels.js';

export const RULES_FIELD = {
  id: 'rules',
  label: 'ルール',
  description: 'ルール用チャンネルに載り、質問にはAIがこれを読んで答えます',
  style: 2, // 何行でも書ける欄
  max_length: 4000, // Discordの上限
  placeholder: '例: 切断したら、その試合をやり直します。\n使えるステージは…',
};

export const rulesModal = (t, text) => modal(`rules:${t.id}`, 'ルールを変える', [{ ...RULES_FIELD, value: text }]);

export const postRules = (env, t, channelId, text) => discord(env, 'POST', `/channels/${channelId}/messages`,
  message(rulesMessage(t, text)));

// いまのルール。チャンネルが無ければ null。参加者が書き込める設定でも、ボットの投稿だけを信じる
export async function readTournamentRules(env, i, t, channels) {
  const channel = rolesOf(env, channels, t).rules;
  if (!channel) return null;
  const posts = await discord(env, 'GET', `/channels/${channel.id}/messages?limit=100`);
  const post = posts.find((p) => p.author.id === i.application_id);
  return { channelId: channel.id, postId: post?.id, text: post?.embeds[0]?.description ?? '' };
}

// ルールの投稿を書き換える。チャンネルや投稿が無ければ（消された、前からある大会）作る。
// text を渡さなければ、文章はそのままで配信のURLだけを今の値に合わせる
export async function saveRules(env, i, t, text) {
  const channels = await listChannels(env, i.guild_id);
  const now = await readTournamentRules(env, i, t, channels);
  if (text === undefined && !now?.postId) return null;
  if (now?.postId) {
    await discord(env, 'PATCH', `/channels/${now.channelId}/messages/${now.postId}`,
      message(rulesMessage(t, text ?? now.text)));
    return now.channelId;
  }
  let channelId = now?.channelId;
  if (!channelId) {
    const parentId = channels.find((c) => c.id === t.discord.channel_id)?.parent_id;
    channelId = (await createChannel(env, i, t, 'rules', channels.find((c) => c.id === parentId))).id;
  }
  await postRules(env, t, channelId, text);
  return channelId;
}
