// 大会のルールの投稿。エントリーのチャンネルの、ボタンのすぐ上に置く。
//
// ルールは大会を作るときに選んで・書いてもらい（sheet.js）、ボットが投稿する。人の投稿を読むには
// 特別な許可が要るが、自分の投稿ならいつでも読める。文章はDiscordにだけ置く（Supabaseには入れない）。

import { discord, message } from './discord.js';
import { isRulesMessage, rulesMessage } from './messages.js';
import { listChannels, rolesOf } from './channels.js';

// 切断したとき。value はルールに載せる文
export const DISCONNECT = {
  redo: { label: 'その1本だけやり直す', value: '切断した1本だけをやり直します。それまでに終わった本数は、そのまま残ります。' },
  lose: { label: '切断した側が、その1本を負け', value: '切断した側が、その1本を負けとします。' },
  staff: { label: '運営が決める', value: 'そのつど運営が決めます。試合の部屋の「運営を呼ぶ」を押してください。' },
};

// 文章で書く項目（Discordの入力欄は5つまで）。合わせて6,000文字に収める（1つの投稿の上限）
export const TEXTS = [
  { key: 'stage', label: 'ステージ', max_length: 400, placeholder: '例: 1本目は「正面対決」。2本目からは、前の1本で負けた人が選びます。' },
  { key: 'change', label: 'キャラや装備の変更', max_length: 400, placeholder: '例: 1本ごとに、キャラもステッカーも変えられます。' },
  { key: 'prize', label: '賞品・賞金', max_length: 400, placeholder: '例: 1位 1万円、2位 5,000円。PayPayで渡します。' },
  { key: 'ban', label: '禁止と罰則', max_length: 400, placeholder: '例: 煽りと替え玉は禁止です。見つけたら、その試合は失格です。' },
  { key: 'other', label: 'そのほか', max_length: 3000, placeholder: '例: 結果の画面は、スクリーンショットを撮っておいてください。' },
];
const OTHER = TEXTS.at(-1);

export const winsText = (n) => `BO${n}（${(n + 1) / 2}本先取）`;
const DISCONNECT_LABEL = '切断したとき';

// 選んだ内容を、ルールに載せる項目にする
const choiceFields = (t, disconnect) => [
  { name: '試合の本数（決勝のほか）', value: winsText(t.best_of) },
  { name: '決勝の本数', value: winsText(t.final_best_of) },
  { name: '3位決定戦', value: t.third_place_match ? 'あり（参加者が4人以上のとき）' : 'なし' },
  { name: DISCONNECT_LABEL, value: DISCONNECT[disconnect].value },
  { name: '相手が来ないとき', value: '開始から10分待っても来なければ、「相手が来ない」ボタンで不戦勝を申請できます。運営が認めると不戦勝になります。' },
];

// 文章の項目を埋め込みにする。「そのほか」は長いので、別の埋め込みの本文に入れる
export function textEmbeds(texts, title, fields = []) {
  const all = [...fields, ...TEXTS.filter((f) => f !== OTHER && texts[f.key]).map((f) => ({ name: f.label, value: texts[f.key] }))];
  return [
    ...(all.length ? [{ title, fields: all }] : []),
    ...(texts.other ? [{ title: OTHER.label, description: texts.other }] : []),
  ];
}

export function embedTexts(embeds) {
  const fields = embeds.flatMap((e) => e.fields ?? []);
  const texts = Object.fromEntries(TEXTS.map((f) => [f.key, fields.find((x) => x.name === f.label)?.value ?? '']));
  texts.other = embeds.find((e) => e.title === OTHER.label)?.description ?? '';
  return texts;
}

export const hasTexts = (texts) => Object.values(texts).some(Boolean);

const ruleEmbeds = (t, { disconnect, texts }) => textEmbeds(texts, undefined, choiceFields(t, disconnect));

// AIに渡す形
const plainRules = (embeds) => embeds.flatMap((e) => [
  ...(e.fields ?? []).map((f) => `${f.name}: ${f.value}`),
  ...(e.description ? [e.description] : []),
]).join('\n');
export const rulesText = (t, rules) => plainRules(ruleEmbeds(t, rules));

export const postRules = (env, channelId, t, rules) => discord(env, 'POST', `/channels/${channelId}/messages`,
  message(rulesMessage(ruleEmbeds(t, rules))));

// いまのルール。チャンネルが無ければ null。参加者が書き込める設定でも、ボットの投稿だけを信じる
export async function readTournamentRules(env, i, t, channels) {
  const old = rolesOf(env, channels, t).rules; // 以前の形の、ルール用のチャンネル
  const channel = old ?? channels.find((c) => c.id === t.discord?.channel_id);
  if (!channel) return null;
  const posts = await discord(env, 'GET', `/channels/${channel.id}/messages?limit=100`);
  const post = posts.find((p) => p.author.id === i.application_id
    && (old || (p.id !== t.discord.entry_message_id && isRulesMessage(p))));
  const embeds = post?.embeds ?? [];
  const texts = embedTexts(embeds);
  // 以前の形は、1つの長い文章。選ぶ項目が無いので、文章は「そのほか」に入れて選び直してもらう
  const chosen = embeds[0]?.fields?.find((f) => f.name === DISCONNECT_LABEL)?.value;
  if (!chosen) texts.other = embeds[0]?.description ?? '';
  return {
    channelId: channel.id,
    postId: post?.id,
    text: plainRules(embeds),
    texts,
    disconnect: Object.keys(DISCONNECT).find((key) => DISCONNECT[key].value === chosen),
    isNew: Boolean(chosen),
  };
}

// ルールの投稿を書き換える。投稿が無ければ（消された、前からある大会）新しく出す
export async function saveRules(env, i, t, rules) {
  const now = await readTournamentRules(env, i, t, await listChannels(env, i.guild_id));
  const channelId = now?.channelId ?? t.discord.channel_id;
  if (now?.postId) {
    await discord(env, 'PATCH', `/channels/${channelId}/messages/${now.postId}`, message(rulesMessage(ruleEmbeds(t, rules))));
  } else {
    await postRules(env, channelId, t, rules);
  }
  return channelId;
}
