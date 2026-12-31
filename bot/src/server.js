// サーバーの入口（「/サーバー準備」）。「はじめに」「ルール」「大会掲示板」「大会を開く」を作る。
//
// どのチャンネルかは、大会のチャンネルと同じくトピックで見分ける。もう一度打つと、足りないものを
// 作り、入口の投稿を書き換える。途中で失敗しても、打ち直せば続きから進む。
//
// 【読むまで見せないしくみ】@everyone から「チャンネルを見る」を外し、確認の質問に答えた人に、
// それを許したロールを付ける。「はじめに」と「ルール」だけは @everyone にも見せておく。
// チャンネルごとに隠すのではないので、人が足したチャンネルや、これから作る大会のチャンネルにも効く。
// ロールのIDは「はじめに」のトピックに書いておく。効いているかは、投稿に「読みました」ボタンがあるかで見る。

import { discord, message, modal, modalValues, user } from './discord.js';
import { listChannels, tournamentIdOf, VIEW_CHANNEL, READ_HISTORY, WRITING, BOT_NEEDS } from './channels.js';
import {
  panelMessage, serverIntroMessage, serverRulesMessage, serverBoardMessage, serverHostMessage, BOARD_TITLE,
} from './messages.js';

const CHANNELS = {
  intro: { name: 'はじめに', topic: 'サーバーの使い方' },
  rules: { name: 'ルール', topic: 'サーバーのルール' },
  board: { name: '大会掲示板', topic: '大会の募集と結果' },
  host: { name: '大会を開く', topic: '大会を開く人への案内' },
};
const KEYS = Object.keys(CHANNELS);
const MEMBER_ROLE = 'メンバー';
const CHAT = { name: 'みんなの雑談', topic: '自由に話せる場所' };

const DRAFT = `1. 相手を傷つける発言や、しつこい迷惑行為はしない
2. 試合中の煽り、わざと試合を長引かせる行為はしない
3. 替え玉・代理での出場、不正なツールの使用はしない
4. 関係のない宣伝や、個人情報の書き込みはしない
5. 困ったときは、試合の部屋の「運営を呼ぶ」か、大会の「質問・意見」へ
6. 守られないときは、大会の失格やサーバーからの退出になることがあります

大会ごとのルールは、各大会の「ルール＆配信URL」が優先です。`;

const topicOf = (env, key) => `${env.SITE_URL}/ ${CHANNELS[key].topic}`;
const roleIdOf = (intro) => intro?.topic.match(/ <@&(\d+)>$/)?.[1];
const introTopic = (env, roleId) => topicOf(env, 'intro') + (roleId ? ` <@&${roleId}>` : '');

function findMine(env, channels) {
  return Object.fromEntries(KEYS.map((key) => [key, channels.find((c) => c.topic?.startsWith(topicOf(env, key)))]));
}

// 募集と結果を出すチャンネル。無ければ undefined
export const boardOf = (env, channels) => findMine(env, channels).board;

const everyoneOn = (channel, guildId) => (channel.permission_overwrites ?? []).find((o) => o.id === guildId);
const has = (bits, bit) => Boolean(BigInt(bits ?? 0) & bit);

// サーバーを作ったときからある「一般」。説明や権限が付いているものと、2つ以上あるものは、人が使い分けていると見て触らない
function findDefaults(channels) {
  const only = (type) => {
    const found = channels.filter((c) => c.type === type && /^(一般|general)$/i.test(c.name));
    return found.length === 1 && !found[0].topic && !found[0].permission_overwrites?.length ? found[0] : undefined;
  };
  return { text: only(0), voice: only(2) };
}

// 人が前から作ってあるルールのチャンネル。あれば、二重に作らずそれを使う（書いてあるものは変えない）
const findOwnRules = (env, channels, guildId) => channels.find((c) => [0, 5].includes(c.type)
  && /ルール|rule/i.test(c.name) && !c.topic?.startsWith(topicOf(env, 'rules')) && !tournamentIdOf(env, c)
  && !has(everyoneOn(c, guildId)?.deny, VIEW_CHANNEL));

const findPost = async (env, i, channel, isIt = () => true) => channel
  && (await discord(env, 'GET', `/channels/${channel.id}/messages?limit=100`))
    .findLast((p) => p.author.id === i.application_id && isIt(p));
// 掲示板には募集と結果もたまるので、入口の投稿だけを題名で見分ける（前の版では /パネル と同じ投稿だった）
const isBoardPost = (env) => (p) => [BOARD_TITLE, panelMessage(env).embeds[0].title].includes(p.embeds[0]?.title);
const isGated = (post) => Boolean(post?.components?.some((r) => r.components.some((c) => c.custom_id === 'read')));

// ---------------------------------------------------------------------------
// 整える
// ---------------------------------------------------------------------------

export async function setupModal(env, i) {
  const channels = await listChannels(env, i.guild_id);
  const mine = findMine(env, channels);
  const [intro, rules] = await Promise.all([mine.intro, mine.rules].map((c) => findPost(env, i, c)));
  return modal('server', 'サーバーの準備', [
    ...(!mine.rules && findOwnRules(env, channels, i.guild_id) ? [] : [{
      id: 'rules', label: 'サーバーのルール', description: '「ルール」チャンネルに載せる文章です。自由に直してください', style: 2,
      value: rules?.embeds[0]?.description ?? DRAFT, max_length: 3000,
    }]),
    ...(mine.board ? [] : [{
      id: 'board', label: '「大会掲示板」と「大会を開く」', description: '募集と結果が出る場所と、運営をしたい人のための場所。/パネル を使い続けるなら、作らなくてよいです',
      options: [['yes', '作る'], ['no', '作らない（/パネル を使う）']], value: 'yes',
    }]),
    {
      id: 'gate',
      label: 'はじめての人に見せるもの',
      description: '「読むまで隠す」にすると、今いる人も、確認が済むまでほかのチャンネルが見えなくなります',
      options: [['on', '読むまで隠す（「はじめに」と「ルール」だけ見せる）'], ['off', '最初から全部見せる']],
      value: intro && !isGated(intro) ? 'off' : 'on',
    },
    ...(Object.values(findDefaults(channels)).some(Boolean) ? [{
      id: 'tidy', label: '最初からある「一般」',
      description: `片づけると、テキストは「${CHAT.name}」に名前が変わり（中身は残ります）、通話のほうは消えます`,
      options: [['yes', '片づける'], ['no', 'そのまま残す']], value: 'yes',
    }] : []),
  ]);
}

// 整えて、打った人への報告を返す
export async function setupServer(env, i) {
  const values = modalValues(i);
  const guild = `/guilds/${i.guild_id}`;
  const [channels, roles] = await Promise.all([listChannels(env, i.guild_id), discord(env, 'GET', `${guild}/roles`)]);
  const mine = findMine(env, channels);
  const introPost = await findPost(env, i, mine.intro);
  const everyone = roles.find((r) => r.id === i.guild_id); // @everyone はサーバーと同じID
  // 「はじめに」が手で消されていても、付けたロールは名前と権限で見分ける
  const memberRole = roles.find((r) => r.id === roleIdOf(mine.intro))
    ?? roles.find((r) => r.name === MEMBER_ROLE && BigInt(r.permissions) === VIEW_CHANNEL);
  const wasGated = isGated(introPost) || Boolean(memberRole && !has(everyone.permissions, VIEW_CHANNEL));
  const notes = [];

  let gate = values.gate === 'on';
  // もう隠してあるサーバーで「見る」を許したロールを配ると、隠していたものまで見えてしまう
  if (gate && !wasGated && !has(everyone.permissions, VIEW_CHANNEL)) {
    gate = false;
    notes.push('⚠️ このサーバーは、もう別の方法でチャンネルを隠しています。中が見えてしまわないように、「読むまで隠す」は付けませんでした。');
  }
  const showAll = (visible) => discord(env, 'PATCH', `${guild}/roles/${i.guild_id}`, {
    permissions: String(visible ? BigInt(everyone.permissions) | VIEW_CHANNEL : BigInt(everyone.permissions) & ~VIEW_CHANNEL),
  });
  // 見せるほうは先に、隠すほうは最後にする。途中で失敗しても、だれも締め出さない
  if (!gate && wasGated) await showAll(true);

  const roleId = memberRole?.id ?? (gate
    ? (await discord(env, 'POST', `${guild}/roles`, { name: MEMBER_ROLE, permissions: String(VIEW_CHANNEL) })).id : null);
  if (gate && mine.intro && roleIdOf(mine.intro) !== roleId) {
    await discord(env, 'PATCH', `/channels/${mine.intro.id}`, { topic: introTopic(env, roleId) });
  }

  const ownRules = mine.rules ? null : findOwnRules(env, channels, i.guild_id);
  const board = Boolean(mine.board) || values.board === 'yes';
  const wanted = { intro: true, rules: !ownRules, board, host: board };
  const made = [];
  for (const [position, key] of KEYS.entries()) {
    if (mine[key] || !wanted[key]) continue;
    mine[key] = await discord(env, 'POST', `${guild}/channels`, {
      name: CHANNELS[key].name,
      type: 0,
      position,
      topic: key === 'intro' ? introTopic(env, roleId) : topicOf(env, key),
      permission_overwrites: [
        {
          id: i.guild_id, type: 0, deny: String(WRITING),
          ...(['intro', 'rules'].includes(key) ? { allow: String(VIEW_CHANNEL | READ_HISTORY) } : {}),
        },
        { id: i.application_id, type: 1, allow: String(BOT_NEEDS) },
      ],
    });
    made.push(key);
  }

  const put = (channel, post, payload) => discord(env, post ? 'PATCH' : 'POST',
    `/channels/${channel.id}/messages${post ? `/${post.id}` : ''}`, message(payload));
  if (mine.rules && values.rules?.trim()) {
    await put(mine.rules, made.includes('rules') ? null : await findPost(env, i, mine.rules),
      serverRulesMessage(env, values.rules.trim(), mine.intro.id, { gate, board }));
  }
  if (board) {
    const boardPost = made.includes('board') ? null : await findPost(env, i, mine.board, isBoardPost(env));
    // 古い投稿は、たまった募集と結果に埋もれて見つからないことがある。そのときは出し直さない
    if (boardPost || made.includes('board')) await put(mine.board, boardPost, serverBoardMessage(env, mine.host.id));
    await put(mine.host, made.includes('host') ? null : await findPost(env, i, mine.host), serverHostMessage(env, mine.board.id));
  }
  const rulesId = (mine.rules ?? ownRules).id;
  await put(mine.intro, introPost, serverIntroMessage(env, rulesId, { gate, board, guide: Boolean(ownRules) }));

  if (gate) {
    if (ownRules) await showToEveryone(env, i.guild_id, ownRules);
    // 打った人が締め出されないように、先に付けておく
    await discord(env, 'PUT', `${guild}/members/${user(i).id}/roles/${roleId}`);
    try {
      if (has(everyone.permissions, VIEW_CHANNEL)) await showAll(false);
      notes.push(`🔒 はじめての人には、<#${mine.intro.id}> と <#${rulesId}> だけが見えます。質問に答えると「${MEMBER_ROLE}」のロールが付き、ほかも見えるようになります。今いる人も、1度だけ答えてもらってください。`);
    } catch (err) {
      console.error(err);
      notes.push('⚠️ あと1つだけ、手で直してください。サーバー設定 → ロール → @everyone の「チャンネルを見る」をオフにすると、読むまで隠せます。');
    }
    const open = channels.filter((c) => ![mine.intro.id, rulesId].includes(c.id) && has(everyoneOn(c, i.guild_id)?.allow, VIEW_CHANNEL));
    if (open.length) {
      notes.push(`⚠️ 次のチャンネルは、個別の設定があるので見えたままです: ${open.slice(0, 10).map((c) => `<#${c.id}>`).join(' ')}`);
    }
    notes.push('ほかのボットを使っている場合は、そのボットにも同じロールを付けてください。');
  }
  if (values.tidy === 'yes') notes.push(...await tidyDefaults(env, i, channels));
  await moveOldChat(env, channels).catch((err) => console.error(err)); // 並び方だけのことなので、準備は止めない
  return [
    'サーバーの準備ができました。',
    ...KEYS.filter((key) => mine[key]).map((key) => `・<#${mine[key].id}>${made.includes(key) ? '（新しく作りました）' : ''}`),
    ...(ownRules ? [`・ルールは、前からある <#${ownRules.id}> を使います`] : []),
    ...notes,
    `招待リンクは、<#${mine.intro.id}> で作ってください。`,
  ].join('\n');
}

// 「みんなの雑談」は区分け（カテゴリ）に入れず、「大会を開く」のすぐ下に並べる
const chatTopic = (env) => `${env.SITE_URL}/ ${CHAT.topic}`;
const CHAT_PLACE = { parent_id: null, position: KEYS.length };

// 最初からある区分けのうち、渡したチャンネルが抜けると空になるもの
const DEFAULT_CATEGORY = /^(テキストチャンネル|ボイスチャンネル|text channels|voice channels)$/i;
const defaultCategoryOf = (channels, channel) => channels.find((c) => c.id === channel.parent_id && DEFAULT_CATEGORY.test(c.name));
async function removeEmptied(env, channels, channel) {
  const category = defaultCategoryOf(channels, channel);
  if (category && channels.every((c) => c.parent_id !== category.id || c.id === channel.id)) {
    await discord(env, 'DELETE', `/channels/${category.id}`);
  }
}

// 前の版で「テキストチャンネル」の中に残した「みんなの雑談」を、外に出す。人がほかの区分けに移したものは触らない
async function moveOldChat(env, channels) {
  const chat = channels.find((c) => c.topic === chatTopic(env));
  if (!chat || !defaultCategoryOf(channels, chat)) return;
  await discord(env, 'PATCH', `/channels/${chat.id}`, CHAT_PLACE);
  await removeEmptied(env, channels, chat);
}

// 最初からある「一般」を片づけて、報告の文を返す。片づけられなくても、準備は終わったことにする。
// テキストを消さずに名前を変えるのは、参加の通知の出る場所と、そこから作った招待リンクを残すため
// （消すと通知が止まる。移すには「サーバー管理」の権限が要り、ボットは持っていない）
async function tidyDefaults(env, i, channels) {
  const { text, voice } = findDefaults(channels);
  const attempt = (run) => run().catch((err) => {
    console.error(err);
    return '⚠️ 「一般」の一部を片づけられませんでした。要らなければ、手で消してください。';
  });
  return (await Promise.all([
    text && attempt(async () => {
      const chat = channels.find((c) => c.type === 0 && c.name.includes('雑談') && !tournamentIdOf(env, c));
      if (chat) {
        return `<#${chat.id}> があるので、<#${text.id}> はそのままにしました。消すときは、先にサーバー設定で「システムメッセージチャンネル」を <#${chat.id}> に変えてください（変えないと、参加の通知が止まります）。`;
      }
      await discord(env, 'PATCH', `/channels/${text.id}`, { name: CHAT.name, topic: chatTopic(env), ...CHAT_PLACE });
      await removeEmptied(env, channels, text);
      return `「一般」を <#${text.id}> に変えました。参加の通知と、ここから作った招待リンクは、今までどおり使えます。`;
    }),
    voice && attempt(async () => {
      // 通話のチャットの書き込みは、消すと戻せない。ここで打ったコマンドへの返事も一緒に消えてしまう
      if (voice.last_message_id || voice.id === i.channel_id) {
        return `通話の <#${voice.id}> は、チャットが使われているので残しました。要らなければ、手で消してください。`;
      }
      await discord(env, 'DELETE', `/channels/${voice.id}`);
      await removeEmptied(env, channels, voice);
      return '通話の「一般」を消しました。';
    }),
  ])).filter(Boolean);
}

// 前からあるルールのチャンネル。ほかの設定は残して、見ることだけを許す
function showToEveryone(env, guildId, channel) {
  const now = everyoneOn(channel, guildId);
  if (has(now?.allow, VIEW_CHANNEL)) return null;
  return discord(env, 'PUT', `/channels/${channel.id}/permissions/${guildId}`, {
    type: 0, allow: String(BigInt(now?.allow ?? 0) | VIEW_CHANNEL), deny: String(now?.deny ?? 0),
  });
}

// ---------------------------------------------------------------------------
// 読んだかの確認。答えは「ルール」に書いてある（messages.js の playerGuide）
// ---------------------------------------------------------------------------

const QUESTIONS = [
  {
    id: 'enter',
    label: '1. 大会に出るには、どうしますか？',
    options: [['chat', '雑談に「出ます」と書く'], ['ok', '募集のお知らせから進んで「エントリーする」を押す'], ['dm', '主催の人に直接連絡する']],
  },
  {
    id: 'help',
    label: '2. 大会でわからないことがあったら？',
    options: [['ok', '大会の「質問・意見」に書く'], ['dm', '運営の人に直接連絡する'], ['none', '何も言わずに抜ける']],
  },
  {
    id: 'agree',
    label: '3. 「ルール」を読んで、守りますか？',
    options: [['no', 'まだ読んでいない'], ['ok', '読みました。守ります']],
  },
];

export const readModal = () => modal('read', '読んだかの確認', QUESTIONS);

export async function passGate(env, i) {
  const answers = modalValues(i);
  const wrong = QUESTIONS.findIndex(({ id }) => answers[id] !== 'ok');
  if (wrong >= 0) return `${wrong + 1}問目の答えが違います。もう一度読んでから、「読みました」を押してください。`;
  const { intro, board, host } = findMine(env, await listChannels(env, i.guild_id));
  const roleId = roleIdOf(intro);
  if (!roleId) return 'いまは、確認しなくても全部のチャンネルが見えます。';
  await discord(env, 'PUT', `/guilds/${i.guild_id}/members/${user(i).id}/roles/${roleId}`);
  return `ありがとうございます！ ほかのチャンネルが見えるようになりました。${board ? `\n大会の募集は <#${board.id}> に出ます。` : ''}`
    + (host ? `\n自分で大会を開いてみたくなったら、<#${host.id}> を見てください。` : '');
}
