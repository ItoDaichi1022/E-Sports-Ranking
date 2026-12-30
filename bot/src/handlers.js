// ボタン・入力欄・コマンドの処理。
//
// ボタンの custom_id は「操作:大会ID」の形（試合IDなどが続くこともある）。ここで受け取る値は利用者が触れるので、
// できるかどうかの判断はすべてDBの bot_ 関数に任せる（ボタンを隠すのは見た目だけ）。

import { rpc, findPlayer, findTournament, UserError } from './db.js';
import {
  discord, DiscordError, reply, replyPublic, update, thinking, editReply, message,
  button, linkButton, row, modal, modalValues, escapeMarkdown, PRIMARY, DANGER,
} from './discord.js';
import { parseJstDate, discordTime } from './dates.js';
import { allDecided, currentMatch, findMatch, nextRound, openMatches, roundLabel, winsNeeded } from './bracket.js';
import {
  siteUrl, nameOf, entryMessage, startRoundRows, finishRow, walkoverRow,
  resultMessage, disputeMessage, walkoverMessage, walkoverDeniedMessage,
} from './messages.js';
import { progress, refreshEntryMessage, send } from './progress.js';

const CATEGORY_NAME = '大会';
const CATEGORY_LIMIT = 50; // Discordの決まり。1つのカテゴリに入るチャンネルの数

export const COMMANDS = [{
  name: 'パネル',
  description: '「大会を作る」ボタンを、このチャンネルに置きます（サーバー管理者用）',
  type: 1,
  default_member_permissions: '32', // サーバー管理
  contexts: [0], // サーバーの中だけ（ダイレクトメッセージでは使えない）
  integration_types: [0],
}];

const user = (i) => i.member.user;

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
    return 'ボットの権限が足りません。サーバーの管理者に「チャンネルの管理」の権限を確認してもらってください。';
  }
  return 'うまくいきませんでした。少し待ってから、もう一度試してください。';
}

// ---------------------------------------------------------------------------
// コマンド
// ---------------------------------------------------------------------------

const commands = {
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

// ---------------------------------------------------------------------------
// ボタン
// ---------------------------------------------------------------------------

const buttons = {
  async create({ env, i }) {
    if (!await findPlayer(env, user(i).id)) return registerModal(i, 'create');
    return createModal();
  },

  // 入力に間違いがあったとき。前の入力は、間違いを伝えた投稿に残してある
  retry: ({ i }) => createModal(Object.fromEntries(
    (i.message.embeds[0]?.fields ?? []).map((f, n) => [CREATE_FIELDS[n].id, f.value === '（空）' ? '' : f.value]),
  )),

  async enter({ env, i, id, later }) {
    if (!await findPlayer(env, user(i).id)) return registerModal(i, `enter:${id}`);
    return enter(env, i, id, later);
  },

  async cancel({ env, i, id, later }) {
    const removed = await rpc(env, 'bot_cancel_entry', { p_tournament_id: id, p_discord_id: user(i).id });
    if (!removed) return reply('この大会にはエントリーしていません。');
    later(refreshEntryMessage(env, id));
    return reply('エントリーを取り消しました。');
  },

  async rename({ env, i }) {
    const player = await findPlayer(env, user(i).id);
    if (!player) return registerModal(i, '');
    return modal('rename', '名前を変える', [{ ...NAME_FIELD, value: player.display_name }]);
  },

  async manage({ env, i, id }) {
    const t = await loadAsOrganizer(env, i, id);
    const lines = ['**運営メニュー**'];
    const rows = [];

    // 部品は5行まで。申請が多いときは、返事をしてからもう一度開いてもらう
    for (const x of t.walkovers.slice(0, 3)) rows.push(walkoverRow(t, x.id, nameOf(t, x.requester_id)));
    if (rows.length) lines.push('不戦勝の申請が届いています。');

    const next = nextRound(t);
    if (next !== null && !rows.length) {
      lines.push(`次は **${roundLabel(t.bracket, next)}** です。`);
      rows.push(...startRoundRows(t, next));
    }
    if (allDecided(t)) {
      lines.push('全試合が終わっています。');
      rows.push(finishRow(t));
    }
    rows.push(row(button('大会を中止する', `delete:${id}`, DANGER)));
    return reply({ content: lines.join('\n'), components: rows });
  },

  async delete({ env, i, id }) {
    const t = await loadAsOrganizer(env, i, id);
    return update({
      content: `**${escapeMarkdown(t.name)}** を中止しますか？\n`
        + `エントリー（${t.entrants.length}人）とサイトの記録、専用のチャンネルが消えます。**元には戻せません。**`,
      components: [row(button('中止して消す', `deleteok:${id}`, DANGER))],
    });
  },

  async deleteok({ env, i, id, later }) {
    const channelId = await rpc(env, 'bot_delete_tournament', {
      p_tournament_id: id, p_discord_id: user(i).id,
    });
    if (channelId) {
      later(discord(env, 'DELETE', `/channels/${channelId}`).catch((err) => {
        console.error(err);
        return editReply(env, i, {
          content: '大会は中止しましたが、チャンネルを消せませんでした。お手数ですが、手で消してください。',
          components: [],
        });
      }));
    }
    return update('大会を中止しました。まもなくチャンネルも消えます。');
  },

  // --- 回戦の開始（運営） ---

  // 配信する試合を選んだ、または「配信なし」を押した。全員に通知が飛ぶので、確認を挟む
  async pick({ env, i, id, args: [index, choice] }) {
    const t = await loadAsOrganizer(env, i, id);
    if (nextRound(t) !== Number(index)) return reply('この回戦は、もう始まっているか、まだ始められません。');
    const matchId = i.data.values?.[0] ?? choice;
    const m = findMatch(t.bracket, matchId);
    const early = new Date(t.date) > new Date() ? `\n⚠️ 開始の予定は ${discordTime(t.date)} です。` : '';
    return reply({
      content: `配信: ${m ? `**${escapeMarkdown(nameOf(t, m.player1Id))}** vs **${escapeMarkdown(nameOf(t, m.player2Id))}**` : 'なし'}\n`
        + `**${roundLabel(t.bracket, Number(index))}** を始めますか？ 出場する${openMatches(t.bracket, Number(index)).length * 2}人に通知が届きます。${early}`,
      components: [row(button('始める', `start:${id}:${index}:${matchId}`, PRIMARY))],
    });
  },

  async start({ env, i, id, args: [index, matchId], later }) {
    const started = await rpc(env, 'bot_start_round', {
      p_tournament_id: id,
      p_round_index: Number(index),
      p_discord_id: user(i).id,
      p_streamed: matchId === 'none' ? [] : [matchId],
    });
    if (!started) return update('この回戦は、もう始まっています。');
    later(progress(env, id));
    return update('始めました。まもなくチャンネルに案内が出ます。');
  },

  // --- 結果の報告（選手） ---

  async win({ env, i, id }) {
    const t = await findTournament(env, id);
    const { match, opponent } = currentMatch(t, user(i).id);
    const wins = winsNeeded(t, match);
    return reply({
      content: `相手: **${escapeMarkdown(opponent.name)}**\n**あなたが勝った**スコアを選んでください。押すとすぐ確定します。`,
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

  async dispute({ env, i, id, args: [matchId] }) {
    const t = await findTournament(env, id);
    const match = findMatch(t?.bracket, matchId);
    const me = t?.entrants.find((e) => e.discordId === user(i).id);
    if (!me || !match || ![match.player1Id, match.player2Id].includes(me.id)) {
      return reply('この試合の選手だけが押せます。');
    }
    const first = await rpc(env, 'bot_claim_notice', {
      p_tournament_id: id, p_kind: 'dispute', p_target: matchId,
    });
    return first ? replyPublic(disputeMessage(t, match, me.id)) : reply('もう運営に伝えてあります。');
  },

  // --- 不戦勝 ---

  async absent({ env, i, id }) {
    const t = await findTournament(env, id);
    const { match, me, opponent } = currentMatch(t, user(i).id);
    const requestId = await rpc(env, 'bot_request_walkover', {
      p_tournament_id: id, p_match_id: match.id, p_discord_id: user(i).id,
    });
    return replyPublic(walkoverMessage(t, requestId, me, opponent));
  },

  woyes: (ctx) => resolveWalkover(ctx, true),
  wono: (ctx) => resolveWalkover(ctx, false),

  // --- 終わり ---

  async finish({ env, i, id, later }) {
    await rpc(env, 'bot_finish_tournament', { p_tournament_id: id, p_discord_id: user(i).id });
    later(progress(env, id));
    return reply('結果を確定しました。まもなく結果発表が出ます。');
  },
};

async function loadAsOrganizer(env, i, id) {
  await rpc(env, 'bot_organizer', { p_tournament_id: id, p_discord_id: user(i).id });
  const t = await findTournament(env, id);
  if (!t) throw new UserError('この大会は、もうありません。');
  return t;
}

async function resolveWalkover({ env, i, id, args: [requestId], later }, approve) {
  const t = await loadAsOrganizer(env, i, id);
  await rpc(env, 'bot_resolve_walkover', {
    p_request_id: requestId, p_discord_id: user(i).id, p_approve: approve,
  });
  const request = t.walkovers.find((x) => x.id === requestId);
  if (approve) later(announceResult(env, id, request.match_id));
  else later(send(env, t, walkoverDeniedMessage(t, request.requester_id)).catch(console.error));
  return update(`**${escapeMarkdown(nameOf(t, request.requester_id))}** の不戦勝を${approve ? '認めました' : '認めませんでした'}。`);
}

// 結果をチャンネルに出し、回戦が終わっていれば次へ進める。投稿に失敗しても結果は入っている
async function announceResult(env, id, matchId) {
  try {
    const t = await findTournament(env, id);
    await send(env, t, resultMessage(env, t, matchId));
  } catch (err) {
    console.error(err);
  }
  await progress(env, id);
}

// ---------------------------------------------------------------------------
// 入力欄の送信
// ---------------------------------------------------------------------------

const modals = {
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

  create({ env, i, later }) {
    const input = modalValues(i);
    const settings = readSettings(input);
    if (typeof settings === 'string') return inputProblem(settings, input);
    // チャンネル作りは3秒を超えることがあるので、先に「考え中」を返す
    later(createTournament(env, i, settings).then(
      (payload) => editReply(env, i, payload),
      (err) => editReply(env, i, inputProblem(errorText(err), input).data),
    ));
    return thinking();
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
  if (!added) return reply('もうエントリー済みです。');
  later(refreshEntryMessage(env, id));
  return reply('エントリーしました！ 出られなくなったら、締切までに「取り消す」を押してください。');
}

// ---------------------------------------------------------------------------
// 大会の作成
// ---------------------------------------------------------------------------

const CREATE_FIELDS = [
  { id: 'name', label: '大会名', max_length: 80, placeholder: '例: 第1回 IgniteArena杯' },
  { id: 'date', label: '開催日時', description: '日本時間', max_length: 30, placeholder: '例: 1/15 21:00' },
  {
    id: 'deadline', label: 'エントリーの締切', description: '時刻だけなら、開催日と同じ日になります',
    max_length: 30, placeholder: '例: 18:00', value: '18:00',
  },
  {
    id: 'capacity', label: '定員', description: '2〜64人。空欄なら64人', max_length: 3,
    placeholder: '64', required: false,
  },
  {
    id: 'stream', label: '配信のURL', description: '決まっていれば。ランキングに入るのはYouTubeで配信する大会だけです',
    max_length: 500, placeholder: 'https://www.youtube.com/…', required: false,
  },
];

function createModal(values = {}) {
  return modal('create', '大会を作る',
    CREATE_FIELDS.map((f) => ({ ...f, value: values[f.id] ?? f.value })));
}

// 入力を bot_create_tournament に渡す形にする。読めない入力があれば、直し方の文を返す
function readSettings(input, now = new Date()) {
  const date = parseJstDate(input.date, now);
  if (!date) return '開催日時を読み取れませんでした。「1/15 21:00」のように入力してください。';
  const deadline = parseJstDate(input.deadline, now, date);
  if (!deadline) return '締切を読み取れませんでした。「18:00」や「1/15 18:00」のように入力してください。';
  return {
    name: input.name,
    date: date.toISOString(),
    entry_deadline: deadline.toISOString(),
    capacity: input.capacity.normalize('NFKC').replace(/人$/, '').trim(),
    stream_url: input.stream,
  };
}

// 間違いを伝える。打ち直しにならないよう、入力した内容を添えて「直す」ボタンを付ける
function inputProblem(text, input) {
  return reply({
    content: `⚠️ ${text}`,
    embeds: [{
      title: '入力した内容',
      fields: CREATE_FIELDS.map((f) => ({ name: f.label, value: input[f.id] || '（空）' })),
    }],
    components: [row(button('入力を直す', 'retry', PRIMARY))],
  });
}

async function createTournament(env, i, settings) {
  const discordId = user(i).id;
  const id = await rpc(env, 'bot_create_tournament', { p_discord_id: discordId, p_settings: settings });
  let channel = null;
  try {
    const t = await findTournament(env, id);
    channel = await createChannel(env, i.guild_id, t);
    const post = await discord(env, 'POST', `/channels/${channel.id}/messages`,
      message(entryMessage(env, { ...t, status: 'recruiting' })));
    await rpc(env, 'bot_open_tournament', {
      p_tournament_id: id, p_discord_id: discordId, p_channel_id: channel.id, p_entry_message_id: post.id,
    });
  } catch (err) {
    // 途中で失敗したら、作りかけを残さない
    const undo = [rpc(env, 'bot_delete_tournament', { p_tournament_id: id, p_discord_id: discordId })];
    if (channel) undo.push(discord(env, 'DELETE', `/channels/${channel.id}`));
    for (const r of await Promise.allSettled(undo)) if (r.status === 'rejected') console.error(r.reason);
    throw err;
  }
  return {
    content: `大会を作りました！ → <#${channel.id}>`,
    components: [row(linkButton('サイトで見る', siteUrl(env, id)))],
  };
}

async function createChannel(env, guildId, t) {
  const channels = await discord(env, 'GET', `/guilds/${guildId}/channels`);
  const category = channels.find((c) => c.type === 4 && c.name === CATEGORY_NAME
      && channels.filter((x) => x.parent_id === c.id).length < CATEGORY_LIMIT)
    ?? await discord(env, 'POST', `/guilds/${guildId}/channels`, { name: CATEGORY_NAME, type: 4 });
  return discord(env, 'POST', `/guilds/${guildId}/channels`, {
    name: t.name.slice(0, 90), type: 0, parent_id: category.id,
  });
}
