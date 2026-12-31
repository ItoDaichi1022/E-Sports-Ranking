// 大会ごとのカテゴリとチャンネル。
//
// 1つの大会につき、カテゴリ1つと、その中に役割ごとのチャンネルを作る。どれがどの役割かは
// DBに持たず、トピック（大会のURL＋説明）で見分ける。トピックを付けられない運営の通話は、
// 「同じカテゴリの、みんなには見えない通話チャンネル」で見分ける。
// 参加者に付けるロールも大会ごとに作り、IDは「選手連絡」のトピックに書いておく。
// 役割のチャンネルが無い大会（以前の形、手で消された）では、大会のチャンネルに出す。

import { discord } from './discord.js';
import { siteUrl } from './messages.js';

const MARK = '🏆 '; // カテゴリにはトピックを付けられないので、名前に印を付ける
const VOICE = 2;
const CATEGORY = 4;

export const VIEW_CHANNEL = 1n << 10n;
const SEND_MESSAGES = 1n << 11n;
const EMBED_LINKS = 1n << 14n;
export const READ_HISTORY = 1n << 16n;
const MANAGE_THREADS = 1n << 34n; // 呼ばれていない部屋（スレッド）も開ける
const PUBLIC_THREADS = 1n << 35n;
const PRIVATE_THREADS = 1n << 36n;
const SEND_IN_THREADS = 1n << 38n;
export const BOT_NEEDS = VIEW_CHANNEL | SEND_MESSAGES | EMBED_LINKS | READ_HISTORY
  | MANAGE_THREADS | PRIVATE_THREADS | SEND_IN_THREADS;

// 読むだけのチャンネルで禁じること。Discordでは、書き込みを禁じても、投稿からスレッドを作って
// 書き込める（別の権限）ので、一緒に禁じる
export const WRITING = SEND_MESSAGES | PUBLIC_THREADS | PRIVATE_THREADS | SEND_IN_THREADS;

// deny: みんなに禁じること。organizers: そのうち運営に許すこと。
// members: 参加者のロールを持つ人に許すこと。
// topic は見分ける印なので、変えると、すでにある大会のチャンネルを見失う。guide はその後ろに付ける説明
const ROLES = {
  // だれでも見られるお知らせ。参加者だけに関わることは notice に出す
  news: { name: 'お知らせ', topic: '大会のお知らせ', deny: WRITING, organizers: SEND_MESSAGES },
  rules: { name: 'ルール＆配信URL', topic: 'ルールと配信のURL', deny: WRITING },
  entry: { name: 'エントリー', topic: 'エントリーの受付', deny: WRITING },
  notice: {
    name: '選手連絡', topic: '締切・開始・催促のお知らせ',
    deny: VIEW_CHANNEL | WRITING, organizers: VIEW_CHANNEL | SEND_MESSAGES, members: VIEW_CHANNEL,
  },
  // 試合ごとの部屋（rooms.js）も、この中にできる。部屋の中で書けるように、参加者には
  // スレッドへの書き込みだけを許す（スレッドは作れないので、書けるのは呼ばれた部屋だけ）
  result: {
    name: '試合・結果', topic: '試合結果の報告',
    deny: VIEW_CHANNEL | WRITING,
    organizers: VIEW_CHANNEL | MANAGE_THREADS | SEND_IN_THREADS,
    members: VIEW_CHANNEL | SEND_IN_THREADS,
  },
  question: { name: '質問・意見', topic: '質問と意見', guide: '（ここにそのまま書くと、1〜2分でAIが答えます）' },
  chat: {
    name: '雑談', topic: '雑談', guide: '（参加者と運営だけが見られます。自由に書けます）',
    deny: VIEW_CHANNEL, organizers: VIEW_CHANNEL | SEND_MESSAGES, members: VIEW_CHANNEL | SEND_MESSAGES,
  },
  staff: {
    name: '運営連絡', topic: '運営への連絡', deny: VIEW_CHANNEL, organizers: VIEW_CHANNEL | SEND_MESSAGES,
  },
  voice: { name: '運営通話', type: VOICE, deny: VIEW_CHANNEL, organizers: VIEW_CHANNEL },
};
export const ROLE_KEYS = Object.keys(ROLES);

const roleName = (t) => `${t.name.slice(0, 80)} 参加者`;
const topicOf = (env, id, role) => `${siteUrl(env, id)} ${ROLES[role].topic}`;
// いちばん初めの形のルール用のチャンネルの名前（トピックは大会のURLだけ）
const oldRulesName = (t) => `ルール-${t.name}`.slice(0, 90);
const categoryName = (t) => `${MARK}${t.name}`.slice(0, 90);

export const listChannels = (env, guildId) => discord(env, 'GET', `/guilds/${guildId}/channels`);

// ---------------------------------------------------------------------------
// 作る
// ---------------------------------------------------------------------------

export const createCategory = (env, guildId, t) => discord(env, 'POST', `/guilds/${guildId}/channels`,
  { name: categoryName(t), type: CATEGORY });

// 参加者のロール。運営も全員に呼びかけられるように、だれでもメンションできるようにする
export const createMemberRole = (env, guildId, t) => discord(env, 'POST', `/guilds/${guildId}/roles`,
  { name: roleName(t), permissions: '0', mentionable: true });

export function createChannel(env, i, t, role, category, memberRoleId) {
  const { name, topic, guide = '', type = 0, deny, organizers, members } = ROLES[role];
  const allow = (id, bits) => ({ id, type: 1, allow: String(bits) });
  return discord(env, 'POST', `/guilds/${i.guild_id}/channels`, {
    name,
    type,
    parent_id: category.id,
    position: ROLE_KEYS.indexOf(role),
    ...(topic ? { topic: topicOf(env, t.id, role) + guide + (role === 'notice' ? ` <@&${memberRoleId}>` : '') } : {}),
    ...(deny ? {
      permission_overwrites: [
        { id: i.guild_id, type: 0, deny: String(deny) }, // @everyone はサーバーと同じID
        allow(i.application_id, BOT_NEEDS),
        ...(members ? [{ id: memberRoleId, type: 0, allow: String(members) }] : []),
        ...(organizers ? t.organizers.filter((o) => o.discordId).map((o) => allow(o.discordId, organizers)) : []),
      ],
    } : {}),
  });
}

// ---------------------------------------------------------------------------
// 見分ける
// ---------------------------------------------------------------------------

const isOurs = (category) => Boolean(category?.name.startsWith(MARK));

// ボットが作ったチャンネルなら、その大会のID
export function tournamentIdOf(env, channel) {
  const mark = `${env.SITE_URL}/tournaments/`;
  return channel?.topic?.startsWith(mark)
    ? channel.topic.slice(mark.length).match(/^([0-9a-f-]{36})\/(?: |$)/)?.[1] ?? null : null;
}

const isStaffVoice = (c) => c.type === VOICE
  && (c.permission_overwrites ?? []).some((o) => o.type === 0 && (BigInt(o.deny ?? 0) & VIEW_CHANNEL));

// その大会のためにボットが作ったチャンネル
export function channelsOf(env, channels, tournamentId) {
  const made = channels.filter((c) => tournamentIdOf(env, c) === tournamentId);
  const categories = categoriesOf(channels, made.map((c) => c.id)).map((c) => c.id);
  return [...made, ...channels.filter((c) => isStaffVoice(c) && categories.includes(c.parent_id))];
}

// 役割 → チャンネル。無い役割は入らない
export function rolesOf(env, channels, t) {
  const made = channelsOf(env, channels, t.id);
  const found = {};
  for (const role of ROLE_KEYS) {
    const channel = role === 'voice' ? made.find(isStaffVoice) : made.find((c) => c.topic?.startsWith(topicOf(env, t.id, role)));
    if (channel) found[role] = channel;
  }
  const url = siteUrl(env, t.id);
  found.rules ??= made.find((c) => c.topic === url && c.id !== t.discord?.channel_id);
  return found;
}

// 渡したチャンネルの大会の、参加者のロールのID。ロールの無い大会（以前の形）では undefined。
// 権限の設定から探すと、管理者が足した別のロールと取り違えるので、トピックだけを見る
export const memberRoleOf = (channels) => channels.map((c) => c.topic?.match(/ <@&(\d+)>$/)?.[1]).find(Boolean);

// 役割 → 投稿先のID。無い役割は、大会のチャンネル。memberRole は参加者のロールのID
export function placesOf(env, channels, t) {
  const roles = rolesOf(env, channels, t);
  roles.news ??= roles.notice; // 「お知らせ」ができる前の大会
  roles.staff ??= roles.voice; // 「運営連絡」ができる前の大会では、通話のチャットに出す
  return {
    ...Object.fromEntries(ROLE_KEYS.map((role) => [role, roles[role]?.id ?? t.discord.channel_id])),
    memberRole: roles.notice && memberRoleOf([roles.notice]),
  };
}

// サーバーが分からないとき（定期処理）は、大会のチャンネルからたどる。1つの大会で何度送っても読むのは1度
export function findPlaces(env, t) {
  t.places ??= discord(env, 'GET', `/channels/${t.discord.channel_id}`)
    .then((main) => listChannels(env, main.guild_id))
    .then((channels) => placesOf(env, channels, t));
  return t.places;
}

// ---------------------------------------------------------------------------
// 変える・片づける
// ---------------------------------------------------------------------------

// 参加者のロールを付ける・外す
export async function setMember(env, guildId, tournamentId, discordId, isMember) {
  const roleId = memberRoleOf(channelsOf(env, await listChannels(env, guildId), tournamentId));
  if (roleId) await discord(env, isMember ? 'PUT' : 'DELETE', `/guilds/${guildId}/members/${discordId}/roles/${roleId}`);
}

// 運営が増えた・減ったとき、運営が見られるチャンネルの権限を合わせる（「ロールの管理」の権限が要る）
export async function setOrganizerAccess(env, guildId, t, discordId, isOrganizer) {
  const roles = rolesOf(env, await listChannels(env, guildId), t);
  await Promise.all(ROLE_KEYS.filter((role) => ROLES[role].organizers && roles[role]).map((role) => {
    const path = `/channels/${roles[role].id}/permissions/${discordId}`;
    return isOrganizer
      ? discord(env, 'PUT', path, { type: 1, allow: String(ROLES[role].organizers) })
      : discord(env, 'DELETE', path);
  }));
}

// 大会名が変わったとき。いまの形では、大会名が付いているのはカテゴリとロールだけ
export async function renameChannels(env, guildId, t) {
  const mainId = t.discord.channel_id;
  const channels = await listChannels(env, guildId);
  const made = channelsOf(env, channels, t.id);
  const old = made.filter((c) => c.topic === siteUrl(env, t.id));
  const roleId = memberRoleOf(made);
  await Promise.all([
    ...categoriesOf(channels, [mainId]).map((c) => [`/channels/${c.id}`, categoryName(t)]),
    ...old.map((c) => [`/channels/${c.id}`, c.id === mainId ? t.name.slice(0, 90) : oldRulesName(t)]),
    ...(roleId ? [[`/guilds/${guildId}/roles/${roleId}`, roleName(t)]] : []),
  ].map(([path, name]) => discord(env, 'PATCH', path, { name })));
}

// 渡したチャンネルが入っている、ボットが作ったカテゴリ
function categoriesOf(channels, ids) {
  const parents = new Set(channels.filter((c) => ids.includes(c.id)).map((c) => c.parent_id));
  return channels.filter((c) => c.type === CATEGORY && parents.has(c.id) && isOurs(c));
}

// そのうち、渡したチャンネルを消すと空になるもの。人が足したチャンネルがあれば残す
export const emptiedCategories = (channels, ids) => categoriesOf(channels, ids)
  .filter((category) => channels.every((c) => c.parent_id !== category.id || ids.includes(c.id)));
