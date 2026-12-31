// ボタン・入力欄・コマンドの処理（運営メニューは organizer.js）。
//
// ボタンの custom_id は「操作:大会ID」の形（試合IDなどが続くこともある）。
// ここで受け取る値は利用者が触れるので、できるかどうかの判断はすべてDBの bot_ 関数に任せる（ボタンを隠すのは見た目だけ）。

import { rpc, findPlayer, findTournament, noticeKey, ALWAYS, UserError } from './db.js';
import {
  discord, DiscordError, reply, replyPublic, update, thinking, thinkingPublic, editReply, message, user,
  button, linkButton, row, modal, modalValues, escapeMarkdown, EPHEMERAL, PRIMARY,
} from './discord.js';
import { currentMatch, findMatch, openMatches, roomIdOf, soloStart, winsNeeded } from './bracket.js';
import {
  siteUrl, entryMessage, introMessages, cancelRow, streamUrlMessage, disputeMessage, disputeStaffMessage, callMessage, callStaffMessage, howToMessage, walkoverMessage, walkoverStaffMessage,
  roomIdMessage, panelMessage,
} from './messages.js';
import { refreshEntryMessage, announceResult, send } from './progress.js';
import { readSettings } from './settings.js';
import { sheet, readSheet, settingsOf, partModal, NEW } from './sheet.js';
import { setRoomId } from './rooms.js';
import { postRules, rulesText, writtenText } from './rules.js';
import { reviewRules } from './review.js';
import { openLobby } from './lobby.js';
import { boardOf, passGate, readModal, setupModal, setupServer } from './server.js';
import {
  createCategory, createChannel, createMemberRole, listChannels, placesOf, setMember, ROLE_KEYS,
} from './channels.js';
import * as organizer from './organizer.js';

export const COMMANDS = [{
  name: 'パネル',
  description: '「大会を作る」ボタンを、このチャンネルに置きます（サーバー管理者用）',
  type: 1,
  default_member_permissions: '32', // サーバー管理
  contexts: [0], // サーバーの中だけ（ダイレクトメッセージでは使えない）
  integration_types: [0],
}, {
  name: 'サーバー準備',
  description: '「はじめに」「ルール」「大会掲示板」「大会を開く」を作ります。もう一度使うと、文章や設定を直せます（サーバー管理者用）',
  type: 1,
  default_member_permissions: '32',
  contexts: [0],
  integration_types: [0],
}];

export async function handle(env, interaction, later) {
  if (!interaction.member) return reply('サーバーの中で使ってください。');

  const [action, id, ...args] = interaction.type === 2
    ? [interaction.data.name] : interaction.data.custom_id.split(':');
  const table = { 2: commands, 3: buttons, 5: modals }[interaction.type];
  const run = table && Object.hasOwn(table, action) ? table[action] : null;
  if (!run) return reply('この操作は、いまは使えません。');

  try {
    return await run({ env, i: interaction, id, args, later });
  } catch (err) {
    return reply(errorText(err));
  }
}

function errorText(err) {
  if (err instanceof UserError) return err.message;
  console.error(err);
  if (err instanceof DiscordError && err.status === 403) {
    return 'ボットの権限が足りません。サーバーの管理者に、ボットの準備のページで「ボットをサーバーに入れる」をもう一度押してもらってください。';
  }
  return 'うまくいきませんでした。少し待ってから、もう一度試してください。';
}

// ---------------------------------------------------------------------------
// コマンド
// ---------------------------------------------------------------------------

const ADMINISTRATOR = 1n << 3n;
const MANAGE_SERVER = (1n << 5n) | ADMINISTRATOR; // 「サーバー管理」か「管理者」
const POST_NEEDS = (1n << 10n) | (1n << 11n) | (1n << 14n); // 見る・送信・埋め込みリンク

// Discordの側でも止めているが、そちらはサーバーの設定で変えられるので、ここでも確かめる
function requireManager(i) {
  if (!(BigInt(i.member.permissions ?? 0) & MANAGE_SERVER)) throw new UserError('「サーバー管理」の権限がある人だけが使えます。');
}

const commands = {
  サーバー準備({ env, i }) {
    requireManager(i);
    return setupModal(env, i);
  },

  パネル({ env, i }) {
    requireManager(i);
    // このチャンネルに、あとから募集と結果も投稿する。コマンドへの返事だけは権限が無くても出せるので、先に確かめる
    const allowed = BigInt(i.app_permissions ?? POST_NEEDS);
    if (!(allowed & ADMINISTRATOR) && (allowed & POST_NEEDS) !== POST_NEEDS) {
      return reply('ボットは、このチャンネルに投稿できません。チャンネルの設定の「権限」で、ボットに'
        + '「チャンネルを見る」「メッセージを送信」「埋め込みリンク」を許可してから、もう一度 /パネル と打ってください。');
    }
    return replyPublic(panelMessage(env));
  },
};

const WALKOVER_WAIT = 10 * 60 * 1000;

const quietly = (promise) => promise.catch((err) => console.error(err));

// 大会と、役割ごとの投稿先
async function findWithPlaces(env, i, id) {
  const [t, channels] = await Promise.all([findTournament(env, id), listChannels(env, i.guild_id)]);
  const at = t?.discord ? placesOf(env, channels, t) : null;
  if (at) t.places = Promise.resolve(at);
  return [t, at];
}

// ---------------------------------------------------------------------------
// ボタン
// ---------------------------------------------------------------------------

const buttons = {
  ...organizer.buttons,

  read: () => readModal(), // 「はじめに」を読んだかの確認

  async create({ env, i }) {
    if (!await findPlayer(env, user(i).id)) return registerModal(i, 'create');
    return reply(sheet({ id: NEW, values: {} }));
  },

  // --- 大会の内容を決める画面（sheet.js） ---

  part: ({ i, id, args: [key] }) => partModal(id, key, readSheet(i).values),

  make({ env, i, later }) {
    const { values } = readSheet(i);
    const settings = readSettings(values); // 直しているあいだに日時が過ぎることもある
    if (typeof settings === 'string') return update(sheet({ id: NEW, values, warning: settings }));
    later(createTournament(env, i, { ...settings, ...settingsOf(values) }, values, later).then(
      (payload) => editReply(env, i, { embeds: [], ...payload }),
      (err) => editReply(env, i, sheet({ id: NEW, values, warning: errorText(err) })),
    ));
    return update('大会を作っています…（10秒ほどかかります）'); // 2度押しできないように、画面ごと置き換える
  },

  async enter({ env, i, id, later }) {
    const player = await findPlayer(env, user(i).id);
    // 前から登録があっても、ふりがなが無い人には、ここで1度だけ聞く（名前もいっしょに確かめてもらう）
    if (!player?.reading) return registerModal(i, `enter:${id}`, player);
    return enter(env, i, id, later);
  },

  async cancel({ env, i, id, later }) {
    const removed = await rpc(env, 'bot_cancel_entry', { p_tournament_id: id, p_discord_id: user(i).id });
    if (!removed) return reply('この大会にはエントリーしていません。');
    later(refreshEntryMessage(env, id));
    later(quietly(setMember(env, i.guild_id, id, user(i).id, false)));
    // 本人だけに見える返事のボタンから押したときは、その返事ごと置き換える
    const text = 'エントリーを取り消しました。';
    return (i.message?.flags & EPHEMERAL) ? update(text) : reply(text);
  },

  async rename({ env, i }) {
    const player = await findPlayer(env, user(i).id);
    if (!player) return registerModal(i, '');
    return modal('rename', '名前を変える', [
      { ...NAME_FIELD, value: player.display_name }, { ...READING_FIELD, value: player.reading },
    ]);
  },

  // --- 試合の部屋（選手） ---

  async room({ env, i, id, args: [matchId] }) {
    const { t, match } = await findRoomMatch(env, i, id, matchId);
    return modal(`room:${id}:${matchId}`, 'ルームIDを入力', [{
      id: 'room', label: 'ルームID', value: roomIdOf(t, match), max_length: 50, placeholder: '例: 1234',
    }]);
  },

  async win({ env, i, id, args: [matchId] }) {
    const t = await findTournament(env, id);
    const { match, opponent } = currentMatch(t, user(i).id, matchId);
    const wins = winsNeeded(t, match);
    return reply({
      content: `相手: **${escapeMarkdown(opponent.name)}**\n**勝者が入力します。** あなたが勝者なら、スコアを選んでください。押すとすぐ確定します。`,
      components: [row(...Array.from({ length: wins },
        (_, lost) => button(`${wins}-${lost}`, `score:${id}:${match.id}:${lost}`, PRIMARY)))],
    });
  },

  async score({ env, i, id, args: [matchId, lost], later }) {
    await rpc(env, 'bot_report_result', {
      p_tournament_id: id, p_match_id: matchId, p_discord_id: user(i).id, p_loser_games: Number(lost),
    });
    later(announceResult(env, id, matchId));
    return update('報告しました！ おめでとうございます。');
  },

  async dispute({ env, i, id, args: [matchId], later }) {
    const [t, at] = await findWithPlaces(env, i, id);
    const { match, me } = playerOf(t, i, matchId);
    const first = await rpc(env, 'bot_claim_notice', {
      p_tournament_id: id, p_kind: 'dispute', p_target: matchId,
    });
    if (!first) {
      return reply(t.notices.has(noticeKey('dispute_ok', matchId, ALWAYS))
        ? '運営が確認して、結果はこのままになりました。まだ伝えたいことがあれば、「運営を呼ぶ」を押してください。' : 'もう運営に伝えてあります。');
    }
    later(quietly(send(env, t, 'staff', disputeStaffMessage(t, match, me.id, at))));
    return replyPublic(disputeMessage(t, match, me.id, at));
  },

  async call({ env, i, id, args: [matchId] }) {
    playerOf(await findTournament(env, id), i, matchId);
    return modal(`call:${id}:${matchId}`, '運営を呼ぶ', [{
      id: 'text', label: 'どうしましたか？', style: 2, max_length: 500, placeholder: '例: 相手が切断して戻ってきません',
    }]);
  },

  // --- 不戦勝 ---

  async absent({ env, i, id, args: [matchId], later }) {
    const [t, at] = await findWithPlaces(env, i, id);
    const { match, me, opponent } = currentMatch(t, user(i).id, matchId);
    // 1試合ずつ配信する回戦では、その試合が始まったときから数える（DBは回戦の開始から数える）
    const startedAt = soloStart(t, match);
    if (startedAt && Date.now() - startedAt < WALKOVER_WAIT) {
      throw new UserError('不戦勝の申請は、試合の開始から10分たってからできます。');
    }
    const requestId = await rpc(env, 'bot_request_walkover', {
      p_tournament_id: id, p_match_id: match.id, p_discord_id: user(i).id,
    });
    later(quietly(send(env, t, 'staff', walkoverStaffMessage(t, match, requestId, me, opponent, at))));
    return replyPublic(walkoverMessage(t, match, me, opponent, at));
  },
};

// 押した人がその試合の選手かを確かめて、試合と本人を返す
function playerOf(t, i, matchId) {
  const match = findMatch(t?.bracket, matchId);
  const me = t?.entrants.find((e) => e.discordId === user(i).id);
  if (!me || !match || ![match.player1Id, match.player2Id].includes(me.id)) {
    throw new UserError('この試合の選手だけが押せます。');
  }
  return { match, me };
}

// ルームIDを入れてよい人（その試合の選手か運営）かを確かめて、試合を返す
async function findRoomMatch(env, i, id, matchId) {
  const t = await findTournament(env, id);
  const match = findMatch(t?.bracket, matchId);
  const mine = t?.entrants.find((e) => e.discordId === user(i).id)?.id;
  if (!match || !([match.player1Id, match.player2Id].includes(mine) || t.organizers.some((o) => o.discordId === user(i).id))) {
    throw new UserError('この試合の選手と運営だけが押せます。');
  }
  if (!t.rounds.some((r) => r.started_at && openMatches(t.bracket, r.round_index).includes(match))) {
    throw new UserError('この試合は、もう結果が出ています。');
  }
  return { t, match };
}

// ---------------------------------------------------------------------------
// 入力欄の送信
// ---------------------------------------------------------------------------

const modals = {
  ...organizer.modals,

  server({ env, i, later }) {
    requireManager(i);
    later(setupServer(env, i).catch((err) => `${errorText(err)}\n直ったら、もう一度 /サーバー準備 と打つと、続きから進みます。`)
      .then((text) => editReply(env, i, text)));
    return thinking();
  },
  read: async ({ env, i }) => reply(await passGate(env, i)),

  // 登録したら、元々やろうとしていた操作に続ける。custom_id は「register:次の操作:大会ID」
  async register({ env, i, later }) {
    const [, next, id] = i.data.custom_id.split(':');
    const { name, reading } = modalValues(i);
    // bot_register_player は、登録済みの人の名前を変えない
    const save = await findPlayer(env, user(i).id) ? 'bot_rename_player' : 'bot_register_player';
    await rpc(env, save, { p_discord_id: user(i).id, p_name: name, p_reading: reading });
    if (next === 'enter') return enter(env, i, id, later);
    if (next === 'create') return reply(sheet({ id: NEW, values: {} }));
    return reply('選手登録ができました。');
  },

  async rename({ env, i }) {
    const { name, reading } = modalValues(i);
    await rpc(env, 'bot_rename_player', { p_discord_id: user(i).id, p_name: name, p_reading: reading });
    return reply('名前を変えました。サイトの表示にも反映されます。');
  },

  // 運営に届いたのを確かめてから、部屋に「呼びました」と出す
  async call({ env, i, id, args: [matchId], later }) {
    const [t, at] = await findWithPlaces(env, i, id);
    const { match, me } = playerOf(t, i, matchId);
    const text = modalValues(i).text.trim();
    if (!text) return reply('困っていることを書いてください。');
    later(send(env, t, 'staff', callStaffMessage(t, match, me.id, text, at)).then(
      () => editReply(env, i, callMessage(t, me.id, text)),
      (err) => {
        console.error(err);
        return editReply(env, i, `運営に知らせられませんでした。少し待ってからもう一度押すか、<#${at.question}> に書いてください。`);
      },
    ));
    return thinkingPublic();
  },

  // ルームID。2人に知らせ、結果を報告するボタンを出す
  async room({ env, i, id, args: [matchId], later }) {
    const { t, match } = await findRoomMatch(env, i, id, matchId);
    const room = modalValues(i).room.trim();
    if (!room) return reply('ルームIDが空です。');
    await setRoomId(env, t, match, room);
    // 古いほうの投稿のボタンは外す（どれを押せばよいか迷わないように）
    if (i.message) later(quietly(discord(env, 'PATCH', `/channels/${i.channel_id}/messages/${i.message.id}`, { components: [] })));
    return replyPublic(roomIdMessage(t, match, room));
  },

  // 大会の内容の1つの種類。ほかの種類で入れたものは残して、画面を書き換える
  part({ i, id }) {
    const { values, locked } = readSheet(i);
    for (const [key, value] of Object.entries(modalValues(i))) values[key] = value.trim();
    return update(sheet({ id, values, locked }));
  },
};

// ---------------------------------------------------------------------------
// 選手登録とエントリー
// ---------------------------------------------------------------------------

const NAME_FIELD = {
  id: 'name',
  label: '選手名',
  description: 'サイトの対戦表や成績に、この名前で公開されます',
  min_length: 1,
  max_length: 32,
};

const READING_FIELD = {
  id: 'reading',
  label: 'ふりがな',
  description: '選手名の読み方。ランキング動画などの読み上げに使います（公開されます）',
  placeholder: '例: Gyu → ぎゅう',
  min_length: 1,
  max_length: 64,
};

// player: もう登録がある人（ふりがなだけが無い）
function registerModal(i, next, player) {
  const name = player?.display_name ?? (i.member.nick ?? user(i).global_name ?? user(i).username).slice(0, 32);
  return modal(`register:${next}`, player ? '選手名とふりがなの確認' : 'はじめての選手登録', [{ ...NAME_FIELD, value: name }, READING_FIELD]);
}

async function enter(env, i, id, later) {
  const added = await rpc(env, 'bot_enter_tournament', { p_tournament_id: id, p_discord_id: user(i).id });
  // エントリー済みでも付け直す（サーバーに入り直した、前に失敗した）
  later(setMember(env, i.guild_id, id, user(i).id, true).catch((err) => {
    console.error(err);
    return editReply(env, i, 'エントリーはできていますが、参加者のロールを付けられませんでした。'
      + '少し待ってから、もう一度「エントリーする」を押してください。だめなら運営に伝えてください。');
  }));
  if (!added) {
    return reply({ content: 'もうエントリー済みです。チャンネルが見えないときは、少し待ってください。', components: [cancelRow({ id })] });
  }
  later(refreshEntryMessage(env, id));
  return reply({
    content: 'エントリーしました！ まもなく、対戦・連絡・雑談のチャンネルが見えるようになります。\n'
      + '出られなくなったら、締切までに取り消してください。下のボタンは「選手連絡」にもあります。\n'
      + 'わからないことは、「質問・意見」にそのまま書くとAIが答えます。',
    components: [cancelRow({ id })],
  });
}

// ---------------------------------------------------------------------------
// 大会の作成
// ---------------------------------------------------------------------------

async function createTournament(env, i, settings, rules, later) {
  const discordId = user(i).id;
  const id = await rpc(env, 'bot_create_tournament', { p_discord_id: discordId, p_settings: settings });
  const made = []; // 作ったもの（カテゴリ・チャンネル・ロール）の場所
  const at = {}; // 役割 → チャンネルのID
  try {
    const t = await findTournament(env, id);
    const category = await createCategory(env, i.guild_id, t);
    made.push(`/channels/${category.id}`);
    const { id: memberRole } = await createMemberRole(env, i.guild_id, t);
    made.push(`/guilds/${i.guild_id}/roles/${memberRole}`);
    // 並び順がそろうように、1つずつ作る
    for (const role of ROLE_KEYS) {
      const channel = await createChannel(env, i, t, role, category, memberRole);
      made.push(`/channels/${channel.id}`);
      at[role] = channel.id;
    }
    const intros = introMessages(env, t, at);
    await discord(env, 'POST', `/channels/${at.entry}/messages`, message(howToMessage(at)));
    await postRules(env, at.rules, t, rules);
    await discord(env, 'POST', `/channels/${at.rules}/messages`, message(streamUrlMessage(t)));
    const [post] = await Promise.all([
      discord(env, 'POST', `/channels/${at.entry}/messages`, message({
        content: 'エントリーすると、対戦・連絡・雑談のチャンネルが見えるようになります。',
        ...entryMessage(env, { ...t, status: 'recruiting' }, at),
      })),
      ...Object.keys(intros).map((role) => discord(env, 'POST', `/channels/${at[role]}/messages`, message(intros[role]))),
    ]);
    await rpc(env, 'bot_open_tournament', {
      p_tournament_id: id, p_discord_id: discordId, p_channel_id: at.entry, p_entry_message_id: post.id,
    });
  } catch (err) {
    // 途中で失敗したら、作りかけを残さない
    const undo = [rpc(env, 'bot_delete_tournament', { p_tournament_id: id, p_discord_id: discordId })];
    undo.push(...made.map((path) => discord(env, 'DELETE', path)));
    for (const r of await Promise.allSettled(undo)) if (r.status === 'rejected') console.error(r.reason);
    throw err;
  }
  const opened = findTournament(env, id);
  later(quietly(opened.then((t) => reviewRules(env, t, rulesText(t, rules), writtenText(rules)))));
  // 大会はもうできているので、募集のお知らせに失敗しても続ける
  const notice = await announceOpening(env, i, opened).catch((err) => {
    console.error(err);
    return '⚠️ 募集のお知らせを出せませんでした。手で知らせてください。';
  });
  return {
    content: `大会を作りました！ → <#${at.entry}>\nルールと配信のURL: <#${at.rules}>\n運営への連絡: <#${at.staff}>（最初に読んでください。「運営メニュー」もここにあります）\n`
      + `参加者の質問: <#${at.question}>（AIがルールを読んで答えます）\n`
      + '配信のURLやルールは、運営メニューからいつでも変えられます。'
      + (notice && `\n${notice}`),
    components: [row(linkButton('サイトで見る', siteUrl(env, id)))],
  };
}

// 募集のお知らせを「大会掲示板」に出す。無いサーバーでは、ボタンを押したチャンネルに出す
async function announceOpening(env, i, opened) {
  const [t, channels] = await Promise.all([opened, listChannels(env, i.guild_id)]);
  const channelId = boardOf(env, channels)?.id ?? i.channel_id;
  if (!channelId) return '';
  t.places = Promise.resolve(placesOf(env, channels, t));
  await openLobby(env, t, channelId);
  return `募集のお知らせ: <#${channelId}>`;
}
