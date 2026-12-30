// ボタン・入力欄・コマンドの処理（運営メニューは organizer.js）。
//
// ボタンの custom_id は「操作:大会ID」の形（試合IDなどが続くこともある）。
// ここで受け取る値は利用者が触れるので、できるかどうかの判断はすべてDBの bot_ 関数に任せる（ボタンを隠すのは見た目だけ）。

import { rpc, findPlayer, findTournament, UserError } from './db.js';
import {
  discord, DiscordError, reply, replyPublic, update, editReply, message, user,
  button, linkButton, row, modal, modalValues, escapeMarkdown, PRIMARY,
} from './discord.js';
import { currentMatch, findMatch, openMatches, roomIdOf, winsNeeded } from './bracket.js';
import {
  siteUrl, entryMessage, introMessages, disputeMessage, disputeStaffMessage, walkoverMessage, walkoverStaffMessage,
  roomIdMessage,
} from './messages.js';
import { refreshEntryMessage, announceResult, send } from './progress.js';
import { createModal, createPanel, createSettings, previousInput } from './settings.js';
import { applyChoice, newDates } from './when.js';
import { setRoomId } from './rooms.js';
import { ask, QUESTION_MAX } from './questions.js';
import { postRules } from './rules.js';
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
  name: '質問',
  description: '大会のルールについて、AIがルールを読んで答えます',
  type: 1,
  contexts: [0],
  integration_types: [0],
  options: [{
    type: 3, name: '内容', description: '例: 切断したらどうなりますか？', required: true, min_length: 2, max_length: QUESTION_MAX,
  }],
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

const commands = {
  質問: ask,

  パネル: () => replyPublic({
    embeds: [{
      title: '大会を開く',
      description: '下のボタンから、だれでも大会を開けます。\n'
        + '専用のチャンネルとエントリーのボタンが自動でできます。\n\n'
        + '1対1のトーナメント／最大64人／同時に開けるのは1人1つまで',
      color: 0xff6a2b,
    }],
    components: [row(button('大会を作る', 'create', PRIMARY), button('名前を変える', 'rename'))],
  }),
};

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

  async create({ env, i }) {
    if (!await findPlayer(env, user(i).id)) return registerModal(i, 'create');
    return createModal();
  },

  // 入力を直しに戻る。前の入力は、日時を選ぶ投稿に残してある
  retry: ({ i, args }) => createModal(previousInput(i), args.join(':')),

  // 日時を選ぶ画面。最後のボタンで大会を作る
  async when(ctx) {
    const { env, i, id, args, later } = ctx;
    if (id) return organizer.changeDates(ctx);
    const input = previousInput(i);
    const state = applyChoice(args, i.data.values?.[0]);
    if (args[0] !== 'done') return update(createPanel(state, input));
    // チャンネル作りは3秒を超えることがあるので、先に返事をする
    later(createTournament(env, i, createSettings(input, state), input.rules.trim()).then(
      (payload) => editReply(env, i, { embeds: [], ...payload }),
      (err) => editReply(env, i, createPanel(state, input, errorText(err))),
    ));
    return update('大会を作っています…');
  },

  async enter({ env, i, id, later }) {
    if (!await findPlayer(env, user(i).id)) return registerModal(i, `enter:${id}`);
    return enter(env, i, id, later);
  },

  async cancel({ env, i, id, later }) {
    const removed = await rpc(env, 'bot_cancel_entry', { p_tournament_id: id, p_discord_id: user(i).id });
    if (!removed) return reply('この大会にはエントリーしていません。');
    later(refreshEntryMessage(env, id));
    later(quietly(setMember(env, i.guild_id, id, user(i).id, false)));
    return reply('エントリーを取り消しました。');
  },

  async rename({ env, i }) {
    const player = await findPlayer(env, user(i).id);
    if (!player) return registerModal(i, '');
    return modal('rename', '名前を変える', [{ ...NAME_FIELD, value: player.display_name }]);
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
    const match = findMatch(t?.bracket, matchId);
    const me = t?.entrants.find((e) => e.discordId === user(i).id);
    if (!me || !match || ![match.player1Id, match.player2Id].includes(me.id)) {
      return reply('この試合の選手だけが押せます。');
    }
    const first = await rpc(env, 'bot_claim_notice', {
      p_tournament_id: id, p_kind: 'dispute', p_target: matchId,
    });
    if (!first) return reply('もう運営に伝えてあります。');
    later(quietly(send(env, t, 'staff', disputeStaffMessage(t, match, me.id, at))));
    return replyPublic(disputeMessage(t, match, me.id, at));
  },

  // --- 不戦勝 ---

  async absent({ env, i, id, args: [matchId], later }) {
    const [t, at] = await findWithPlaces(env, i, id);
    const { match, me, opponent } = currentMatch(t, user(i).id, matchId);
    const requestId = await rpc(env, 'bot_request_walkover', {
      p_tournament_id: id, p_match_id: match.id, p_discord_id: user(i).id,
    });
    later(quietly(send(env, t, 'staff', walkoverStaffMessage(t, match, requestId, me, opponent, at))));
    return replyPublic(walkoverMessage(t, match, me, opponent, at));
  },
};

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

  // 登録したら、元々やろうとしていた操作に続ける。custom_id は「register:次の操作:大会ID」
  async register({ env, i, later }) {
    const [, next, id] = i.data.custom_id.split(':');
    await rpc(env, 'bot_register_player', { p_discord_id: user(i).id, p_name: modalValues(i).name });
    if (next === 'enter') return enter(env, i, id, later);
    // 入力欄の送信に、続けて別の入力欄は出せない（Discordの決まり）。ボタンを挟む
    if (next === 'create') {
      return reply({
        content: '選手登録ができました。続けて大会を作れます。',
        components: [row(button('大会を作る', 'create', PRIMARY))],
      });
    }
    return reply('選手登録ができました。');
  },

  async rename({ env, i }) {
    await rpc(env, 'bot_rename_player', { p_discord_id: user(i).id, p_name: modalValues(i).name });
    return reply('名前を変えました。サイトの表示にも反映されます。');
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

  // 名前などを入れたら、日時を選ぶ画面へ。args は、直しに戻る前に選んであった日時
  create({ i, args: [start, deadline = ''] }) {
    const state = start ? { ...newDates(), start, deadline } : newDates();
    return (start ? update : reply)(createPanel(state, modalValues(i)));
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

function registerModal(i, next) {
  const name = (i.member.nick ?? user(i).global_name ?? user(i).username).slice(0, 32);
  return modal(`register:${next}`, 'はじめての選手登録', [{ ...NAME_FIELD, value: name }]);
}

async function enter(env, i, id, later) {
  const added = await rpc(env, 'bot_enter_tournament', { p_tournament_id: id, p_discord_id: user(i).id });
  // エントリー済みでも付け直す（サーバーに入り直した、前に失敗した）
  later(setMember(env, i.guild_id, id, user(i).id, true).catch((err) => {
    console.error(err);
    return editReply(env, i, 'エントリーはできていますが、参加者のロールを付けられませんでした。'
      + '少し待ってから、もう一度「エントリーする」を押してください。だめなら運営に伝えてください。');
  }));
  if (!added) return reply('もうエントリー済みです。チャンネルが見えないときは、少し待ってください。');
  later(refreshEntryMessage(env, id));
  return reply('エントリーしました！ まもなく、対戦や連絡のチャンネルが見えるようになります。\n出られなくなったら、締切までに「取り消す」を押してください。');
}

// ---------------------------------------------------------------------------
// 大会の作成
// ---------------------------------------------------------------------------

async function createTournament(env, i, settings, rules) {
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
    await postRules(env, at.entry, rules); // エントリーのボタンのすぐ上に来るように、先に出す
    const [post] = await Promise.all([
      discord(env, 'POST', `/channels/${at.entry}/messages`, message({
        content: 'エントリーすると、対戦や連絡のチャンネルが見えるようになります。',
        ...entryMessage(env, { ...t, status: 'recruiting' }),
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
  return {
    content: `大会を作りました！ → <#${at.entry}>\n運営用: <#${at.staff}>\n`
      + '配信のURLやルールは、運営メニューからいつでも変えられます。',
    components: [row(linkButton('サイトで見る', siteUrl(env, id)))],
  };
}

