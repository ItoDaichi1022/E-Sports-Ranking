// 「ルール＆配信URL」のチャンネルに置く、大会のルールと配信のURLの投稿。
// このチャンネルが無い大会（以前の形）では、ルールはエントリーのチャンネルにある。
//
// ルールは大会を作るときに選んで・書いてもらい（sheet.js）、ボットが投稿する。人の投稿を読むには
// 特別な許可が要るが、自分の投稿ならいつでも読める。文章はDiscordにだけ置く（Supabaseには入れない）。

import { discord, message } from './discord.js';
import { isRulesMessage, isStreamUrlMessage, rulesMessage, streamUrlMessage } from './messages.js';
import { listChannels, rolesOf } from './channels.js';

// 選ぶ項目。options は「値: [選択欄に出す言葉, ルールに載せる文]」
export const CHOICES = [
  {
    id: 'stage_first', label: '1本目のステージ', description: '「決まったステージ」なら、下の「ステージの補足」に名前を書いてください',
    options: {
      fixed: ['決まったステージ', '決まったステージで始めます。ステージの名前は「ステージの補足」にあります。'],
      random: ['ランダム', 'ランダムで決めます。'],
      talk: ['2人で相談', '2人で相談して決めます。'],
    },
  },
  {
    id: 'stage_next', label: '2本目からのステージ',
    options: {
      loser: ['前の1本で負けた人が選ぶ', '前の1本で負けた人が選びます。'],
      winner: ['前の1本で勝った人が選ぶ', '前の1本で勝った人が選びます。'],
      same: ['1本目と同じ', '1本目と同じステージを使います。'],
      random: ['ランダム', '1本ごとに、ランダムで決めます。'],
      talk: ['2人で相談', '1本ごとに、2人で相談して決めます。'],
    },
  },
  {
    id: 'character', label: 'キャラの変更',
    options: {
      free: ['1本ごとに変えてよい', '2人とも、1本ごとに変えられます。'],
      loser: ['前の1本で負けた人だけ変えてよい', '前の1本で負けた人だけが変えられます。'],
      none: ['試合の途中では変えられない', '1試合が終わるまで変えられません。'],
    },
  },
  {
    id: 'penalty', label: '違反したとき',
    options: {
      match: ['その試合を負けにする', '違反した人は、その試合を負けとします。'],
      out: ['大会を失格にする', '違反した人は、大会を失格とします。'],
      staff: ['運営が決める', 'そのつど運営が決めます。'],
    },
  },
];

// 文章で書く項目。合わせて6,000文字に収める（1つの投稿の上限）。old は、前の版で投稿したルールでの項目名
export const TEXTS = [
  { id: 'stage', label: 'ステージの補足', old: 'ステージ', max_length: 400, placeholder: '例: 1本目は「正面対決」。同じステージは続けて選べません。' },
  { id: 'change', label: 'キャラや装備の補足', old: 'キャラや装備の変更', max_length: 400, placeholder: '例: ステッカーも、1本ごとに変えられます。' },
  { id: 'ban', label: '禁止すること', old: '禁止と罰則', max_length: 400, placeholder: '例: 煽り、替え玉、わざと切断すること。' },
  { id: 'prize', label: '賞品・賞金', max_length: 400, placeholder: '例: 1位 1万円、2位 5,000円。PayPayで渡します。' },
  { id: 'other', label: 'そのほか', max_length: 3000, placeholder: '例: 結果の画面は、スクリーンショットを撮っておいてください。' },
];
export const OTHER = TEXTS.at(-1);

export const winsText = (n) => `BO${n}（${(n + 1) / 2}本先取）`;

// ルールの投稿の中身。values は「項目のid: 選んだ値か、書いた文章」。空の項目は載せない。
// 「そのほか」は長いので、別の埋め込みの本文に入れる
function ruleEmbeds(t, values) {
  const field = (id) => {
    const choice = CHOICES.find((c) => c.id === id);
    const item = choice ?? TEXTS.find((x) => x.id === id);
    const value = choice ? choice.options[values[id]]?.[1] : values[id];
    return value ? [{ name: item.label, value }] : [];
  };
  return [
    {
      fields: [
        { name: '試合の本数（決勝以外）', value: winsText(t.best_of) },
        { name: '決勝の本数', value: winsText(t.final_best_of) },
        { name: '3位決定戦', value: t.third_place_match ? 'あり（参加者が4人以上のとき）' : 'なし' },
        ...['stage_first', 'stage_next', 'stage', 'character', 'change'].flatMap(field),
        { name: '相手が来ないとき', value: '開始から10分待っても来なければ、「相手が来ない」ボタンで不戦勝を申請できます。運営が認めると不戦勝になります。' },
        ...['ban', 'penalty', 'prize'].flatMap(field),
      ],
    },
    ...(values.other ? [{ title: OTHER.label, description: values.other }] : []),
  ];
}

// 投稿から values に戻す
function readEmbeds(embeds) {
  const fields = embeds.flatMap((e) => e.fields ?? []);
  const values = { other: embeds.find((e) => e.title === OTHER.label)?.description };
  for (const c of CHOICES) {
    const text = fields.find((f) => f.name === c.label)?.value;
    values[c.id] = Object.keys(c.options).find((key) => c.options[key][1] === text);
  }
  for (const x of TEXTS) values[x.id] ??= fields.find((f) => f.name === x.label || f.name === x.old)?.value;
  return values;
}

// 本数と3位決定戦のほかに、何か決めてあるか
export const hasDetails = (values) => [...CHOICES, ...TEXTS].some((x) => values[x.id]);

// AIに渡す形
const plainRules = (embeds) => embeds.flatMap((e) => [
  ...(e.fields ?? []).map((f) => `${f.name}: ${f.value}`),
  ...(e.description ? [e.description] : []),
]).join('\n');
export const rulesText = (t, values) => plainRules(ruleEmbeds(t, values));
// そのうち、運営が自分で書いた文章だけ
export const writtenText = (values) => TEXTS.filter((x) => values[x.id]).map((x) => `${x.label}: ${values[x.id]}`).join('\n');

export const postRules = (env, channelId, t, values) => discord(env, 'POST', `/channels/${channelId}/messages`,
  message(rulesMessage(ruleEmbeds(t, values))));

// いまのルール。チャンネルが無ければ null。参加者が書き込める設定でも、ボットの投稿だけを信じる
export async function readTournamentRules(env, i, t, channels) {
  const own = rolesOf(env, channels, t).rules;
  const channel = own ?? channels.find((c) => c.id === t.discord?.channel_id);
  if (!channel) return null;
  const posts = await discord(env, 'GET', `/channels/${channel.id}/messages?limit=100`);
  const mine = posts.filter((p) => p.author.id === i.application_id && p.id !== t.discord.entry_message_id);
  const post = mine.find(isRulesMessage)
    ?? (own && mine.find((p) => !isStreamUrlMessage(p))); // 以前の形では、題名の違うことがある
  const embeds = post?.embeds ?? [];
  const values = readEmbeds(embeds);
  // 以前の形は、1つの長い文章。選ぶ項目が無いので、文章は「そのほか」に入れて選び直してもらう
  const fields = embeds.flatMap((e) => e.fields ?? []);
  const isNew = fields.length > 0;
  if (!isNew) values.other = embeds[0]?.description;
  // 前の版にだけあった項目。変えるときに消えてしまわないように、文章として渡す
  const disconnect = fields.find((f) => f.name === '切断したとき');
  return {
    channelId: channel.id,
    postId: post?.id,
    text: plainRules(embeds),
    values,
    isNew,
    removed: disconnect ? `${disconnect.name}: ${disconnect.value}` : '',
  };
}

// ルールの投稿を書き換える。投稿が無ければ（消された、前からある大会）新しく出す
export async function saveRules(env, i, t, values) {
  const now = await readTournamentRules(env, i, t, await listChannels(env, i.guild_id));
  const channelId = now?.channelId ?? t.discord.channel_id;
  if (now?.postId) {
    await discord(env, 'PATCH', `/channels/${channelId}/messages/${now.postId}`, message(rulesMessage(ruleEmbeds(t, values))));
  } else {
    await postRules(env, channelId, t, values);
  }
  return channelId;
}

// 配信のURLの投稿を書き換える。「ルール＆配信URL」が無い大会では何もしない（エントリーの投稿に載る）
export async function saveStreamUrl(env, i, t) {
  const { rules: channel } = rolesOf(env, await listChannels(env, i.guild_id), t);
  if (!channel) return;
  const path = `/channels/${channel.id}/messages`;
  const posts = await discord(env, 'GET', `${path}?limit=100`);
  const post = posts.find((p) => p.author.id === i.application_id && isStreamUrlMessage(p));
  await discord(env, post ? 'PATCH' : 'POST', post ? `${path}/${post.id}` : path, message(streamUrlMessage(t)));
}
