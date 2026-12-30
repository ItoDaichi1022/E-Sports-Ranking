// 大会のルールの投稿。エントリーのチャンネルの、ボタンのすぐ上に置く。
//
// ルールは大会を作るときに入力してもらい、ボットが投稿する。人の投稿を読むには特別な許可が
// 要るが、自分の投稿ならいつでも読める。文章はDiscordにだけ置く（Supabaseには入れない）。

import { discord, message, modal } from './discord.js';
import { isRulesMessage, rulesMessage } from './messages.js';
import { listChannels, rolesOf } from './channels.js';

export const RULES_FIELD = {
  id: 'rules',
  label: 'ルール',
  description: 'エントリーのチャンネルに載ります。参加者の質問には、AIがこれを読んで答えます',
  style: 2, // 何行でも書ける欄
  max_length: 4000, // Discordの上限
  placeholder: '例: 3位決定戦はあります。\n切断したら、その試合をやり直します。\n10分の遅刻で不戦敗です。',
};

export const rulesModal = (t, text) => modal(`rules:${t.id}`, 'ルールを変える', [{ ...RULES_FIELD, value: text }]);

export const postRules = (env, channelId, text) => discord(env, 'POST', `/channels/${channelId}/messages`,
  message(rulesMessage(text)));

// いまのルール。チャンネルが無ければ null。参加者が書き込める設定でも、ボットの投稿だけを信じる
export async function readTournamentRules(env, i, t, channels) {
  const old = rolesOf(env, channels, t).rules; // 以前の形の、ルール用のチャンネル
  const channel = old ?? channels.find((c) => c.id === t.discord?.channel_id);
  if (!channel) return null;
  const posts = await discord(env, 'GET', `/channels/${channel.id}/messages?limit=100`);
  const post = posts.find((p) => p.author.id === i.application_id
    && (old || (p.id !== t.discord.entry_message_id && isRulesMessage(p))));
  return { channelId: channel.id, postId: post?.id, text: post?.embeds[0]?.description ?? '' };
}

// ルールの投稿を書き換える。投稿が無ければ（消された、前からある大会）新しく出す
export async function saveRules(env, i, t, text) {
  const now = await readTournamentRules(env, i, t, await listChannels(env, i.guild_id));
  const channelId = now?.channelId ?? t.discord.channel_id;
  if (now?.postId) {
    await discord(env, 'PATCH', `/channels/${channelId}/messages/${now.postId}`, message(rulesMessage(text)));
  } else {
    await postRules(env, channelId, text);
  }
  return channelId;
}
