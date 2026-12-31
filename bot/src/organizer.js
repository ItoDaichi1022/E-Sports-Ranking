// 運営メニュー。大会の編集・参加者・運営・組み合わせ・回戦の開始・結果の修正・確定・中止。
//
// 押せる人の確認はすべてDBの関数がする。メニューは今の状態で使えるものだけを並べる。

import {
  addNotices, releaseNotice, rpc, findTournament, UserError, ALWAYS,
} from './db.js';
import {
  discord, reply, update, editReply, modal, modalValues, user, button, row, userSelect, escapeMarkdown,
  PRIMARY, DANGER,
} from './discord.js';
import { discordTime } from './dates.js';
import {
  allDecided, chosenStream, disputesOf, findMatch, firstRoundOpen, fixableMatches, matchLabel, nextRound, openMatches, pairKey, roomIdOf,
  roundIndexOf, roundLabel, waitingMatches, winsNeeded,
} from './bracket.js';
import {
  nameOf, chosenText, startRoundRows, nextMatchRows, selectRows, finishRow, walkoverRow, scoreText,
  disputeNote, disputeRows, disputeOkMessage, walkoverDeniedMessage, rescheduledMessage, swappedMessage, rulesNotice, streamUrlMessage,
} from './messages.js';
import { progress, refreshEntryMessage, send, sendToRoom, announceResult, announceFix, announceStream, startNext } from './progress.js';
import { editModal, readChanges, inputProblem, previousInput, tightNote } from './settings.js';
import { readTournamentRules, rulesText, saveRules, saveStreamUrl, writtenText } from './rules.js';
import { sheet, readSheet, settingsOf } from './sheet.js';
import { reviewRules } from './review.js';
import { closeLobby, refreshLobby } from './lobby.js';
import {
  channelsOf, emptiedCategories, findPlaces, listChannels, memberRoleOf, renameChannels, setMember, setOrganizerAccess,
} from './channels.js';

const bold = (text) => `**${escapeMarkdown(text)}**`;

async function load(env, i, id) {
  await rpc(env, 'bot_organizer', { p_tournament_id: id, p_discord_id: user(i).id });
  const t = await findTournament(env, id);
  if (!t) throw new UserError('この大会は、もうありません。');
  return t;
}

const quietly = (promise) => promise.catch((err) => console.error(err));
const playerRows = (customId, placeholder, players) => selectRows(customId, placeholder,
  players.map((p) => ({ label: p.name, value: p.id })));

export const buttons = {
  async manage({ env, i, id }) {
    const t = await load(env, i, id);
    const lines = ['**運営メニュー**'];
    const rows = [];

    // 部品は5行まで。申請が多いときは、返事をしてからもう一度開いてもらう
    for (const x of t.walkovers.slice(0, 3)) rows.push(walkoverRow(t, x.id, nameOf(t, x.requester_id)));
    if (rows.length) lines.push('不戦勝の申請が届いています。');

    const next = nextRound(t);
    if (next !== null && !rows.length) {
      lines.push(`次は **${roundLabel(t.bracket, next)}** です。${chosenText(t, next)}`);
      rows.push(...startRoundRows(t, next));
    }
    if (t.status === 'running' && waitingMatches(t).length && !rows.length) {
      lines.push('配信の順番を待っている試合があります。前の試合の途中でも、選ぶと始められます。');
      rows.push(...nextMatchRows(t));
    }
    if (allDecided(t)) {
      lines.push('全試合が終わっています。');
      rows.push(finishRow(t));
    }
    if (disputesOf(t).length) {
      lines[lines.length - 1] += disputeNote(t);
      rows.push(...disputeRows(t));
    }

    const tools = [button('大会を編集', `settings:${id}`), button('ルールを変える', `rules:${id}`)];
    if (t.status === 'recruiting') tools.push(button('参加者を外す', `kick:${id}`));
    else if (firstRoundOpen(t)) tools.push(button('組み合わせを変える', `swap:${id}`));
    else tools.push(button('結果を直す', `fix:${id}`));
    tools.push(button('運営を変える', `orgs:${id}`), button('大会を中止する', `delete:${id}`, DANGER));
    return reply({ content: lines.join('\n'), components: [...rows, row(...tools)] });
  },

  // --- 編集 ---

  async settings({ env, i, id }) {
    return update(settingsMenu(await load(env, i, id)));
  },
  edit: async ({ env, i, id }) => editModal(await load(env, i, id)),
  editretry: async ({ env, i, id }) => editModal(await load(env, i, id), previousInput(i)),

  async rules({ env, i, id }) {
    const [t, channels] = await Promise.all([load(env, i, id), listChannels(env, i.guild_id)]);
    const now = await readTournamentRules(env, i, t, channels);
    const locked = t.status !== 'recruiting';
    return reply(sheet({
      id,
      locked,
      values: {
        ...now?.values,
        other: [now?.values.other, now?.removed].filter(Boolean).join('\n'),
        best_of: String(t.best_of),
        final_best_of: String(t.final_best_of),
        // 以前の形の大会では「なし」が初期値のままかもしれないので、選び直してもらう
        ...(t.third_place_match || locked || now?.isNew ? { third_place_match: String(t.third_place_match) } : {}),
      },
    }));
  },
  async saverules({ env, i, id, later }) {
    const before = await load(env, i, id);
    const now = readSheet(i);
    const settings = settingsOf(now.values);
    const changed = Object.keys(settings).filter((key) => settings[key] !== before[key]);
    if (!now.locked && changed.length) {
      try {
        await rpc(env, 'bot_update_tournament', {
          p_tournament_id: id, p_discord_id: user(i).id, p_settings: Object.fromEntries(changed.map((key) => [key, settings[key]])),
        });
      } catch (err) {
        if (err instanceof UserError) return update(sheet({ id, ...now, warning: err.message }));
        throw err;
      }
    }
    later(applyRules(env, i, id, now));
    return update('ルールを変えています…');
  },

  // --- 参加者を外す ---

  async kick({ env, i, id }) {
    const t = await load(env, i, id);
    const rows = [
      ...playerRows(`kick1:${id}`, '外す人を選ぶ', t.entrants),
      ...playerRows(`unblock:${id}`, '再エントリーの禁止を解く', t.blocked).slice(0, 1),
    ];
    return update(rows.length ? { content: 'だれを外しますか？', components: rows } : 'まだ参加者がいません。');
  },
  async kick1({ env, i, id }) {
    const t = await load(env, i, id);
    const [playerId] = i.data.values;
    return update({
      content: `${bold(nameOf(t, playerId))} を外しますか？`,
      components: [row(
        button('外す', `kick2:${id}:${playerId}:no`, PRIMARY),
        button('外して、再エントリーも断る', `kick2:${id}:${playerId}:block`, DANGER),
      )],
    });
  },
  async kick2({ env, i, id, args: [playerId, block], later }) {
    const target = (await load(env, i, id)).entrants.find((e) => e.id === playerId)?.discordId;
    const removed = await rpc(env, 'bot_remove_entry', {
      p_tournament_id: id, p_discord_id: user(i).id, p_player_id: playerId, p_block: block === 'block',
    });
    later(refreshEntryMessage(env, id));
    if (removed && target) later(quietly(setMember(env, i.guild_id, id, target, false)));
    return update(removed ? '外しました。' : 'もうエントリーしていませんでした。');
  },
  async unblock({ env, i, id }) {
    await rpc(env, 'bot_unblock_entry', {
      p_tournament_id: id, p_discord_id: user(i).id, p_player_id: i.data.values[0],
    });
    return update('禁止を解きました。もう一度エントリーできます。');
  },

  // --- 運営 ---

  async orgs({ env, i, id }) {
    const t = await load(env, i, id);
    return update({
      content: `いまの運営: ${t.organizers.map((o) => bold(o.name)).join('、')}\n`
        + '追加した人は、中止を含めて同じ操作ができます。',
      components: [
        row(userSelect(`orgadd:${id}`, '運営に追加する人を選ぶ')),
        // 作った人は外せない
        ...playerRows(`orgdel:${id}`, '運営から外す人を選ぶ', t.organizers.filter((o) => o.id !== t.creatorId)).slice(0, 1),
      ],
    });
  },
  async orgadd({ env, i, id, later }) {
    const [target] = i.data.values;
    const added = await rpc(env, 'bot_add_organizer', {
      p_tournament_id: id, p_discord_id: user(i).id, p_target_discord_id: target,
    });
    if (!added) return update('その人は、もう運営です。');
    const done = `<@${target}> を運営に追加しました。`;
    later(findTournament(env, id).then((t) => setAccess(env, i, t, target, true, done)));
    return update(done);
  },
  async orgdel({ env, i, id, later }) {
    const t = await load(env, i, id);
    const target = t.organizers.find((o) => o.id === i.data.values[0])?.discordId;
    await rpc(env, 'bot_remove_organizer', {
      p_tournament_id: id, p_discord_id: user(i).id, p_player_id: i.data.values[0],
    });
    const done = '運営から外しました。';
    if (target) later(setAccess(env, i, t, target, false, done));
    return update(done);
  },

  // --- 組み合わせの入れ替え（1回戦が始まるまで） ---

  async swap({ env, i, id }) {
    const t = await load(env, i, id);
    return update({
      content: '入れ替える2人を選びます。**1人目**はだれですか？',
      components: playerRows(`swap1:${id}`, '1人目を選ぶ', t.entrants),
    });
  },
  async swap1({ env, i, id }) {
    const t = await load(env, i, id);
    const [first] = i.data.values;
    return update({
      content: `${bold(nameOf(t, first))} と、だれを入れ替えますか？ 選ぶとすぐ入れ替わります。`,
      components: playerRows(`swap2:${id}:${first}`, '2人目を選ぶ', t.entrants.filter((e) => e.id !== first)),
    });
  },
  async swap2({ env, i, id, args: [first], later }) {
    const [second] = i.data.values;
    await rpc(env, 'bot_swap_entrants', {
      p_tournament_id: id, p_discord_id: user(i).id, p_player_a: first, p_player_b: second,
    });
    const t = await findTournament(env, id);
    later(quietly(send(env, t, 'notice', swappedMessage(env, t, [first, second]))));
    return update(`${bold(nameOf(t, first))} と ${bold(nameOf(t, second))} を入れ替えました。`);
  },

  // --- 回戦の開始 ---

  // 配信する試合を選んだらルームIDを聞く。「〜で始める」を押したら確認を出す（全員に通知が飛ぶため）
  async pick({ env, i, id, args: [arg, choice] }) {
    const t = await load(env, i, id);
    const index = Number(arg);
    if (nextRound(t) !== index) return reply('この回戦は、もう始まっているか、まだ始められません。');
    const matchId = i.data.values?.[0] ?? choice;
    const chosen = chosenStream(t, index);
    if (matchId !== 'none' && (i.data.values || matchId !== chosen?.id)) {
      const m = findMatch(t.bracket, matchId);
      if (!m) return reply('試合が見つかりません。');
      return modal(`stream:${id}:${matchId}`, '配信台を決める', [{
        id: 'room',
        label: 'ルームID',
        description: `${nameOf(t, m.player1Id)} vs ${nameOf(t, m.player2Id)}（まだなら空欄）`,
        value: roomIdOf(t, m),
        max_length: 50,
        required: false,
      }]);
    }
    const early = new Date(t.date) > new Date() ? `\n⚠️ 開始の予定は ${discordTime(t.date)} です。` : '';
    const several = matchId !== 'none' && openMatches(t.bracket, index).length > 1;
    return reply({
      content: `${chosen ? chosenText(t, index) : '配信: なし'}\n`
        + `**${roundLabel(t.bracket, index)}** を始めますか？ 出場する${openMatches(t.bracket, index).length * 2}人に通知が届きます。${early}${several
          ? '\n・**全試合を同時に始める**: ほかの試合も、いま始まります\n・**1試合ずつ配信する**: 配信台の試合だけを始めます。終わるたびに、次の試合を選びます' : ''}${disputeNote(t)}`,
      components: matchId === 'none' && chosen ? startRoundRows(t, index).slice(-1)
        : [row(
          button(several ? '全試合を同時に始める' : '始める', `start:${id}:${index}:${matchId}`, PRIMARY),
          ...(several ? [button('1試合ずつ配信する', `solo:${id}:${index}:${matchId}`, PRIMARY)] : []),
        )],
    });
  },
  async unstream({ env, i, id, args: [index], later }) {
    const t = await load(env, i, id);
    if (nextRound(t) !== Number(index)) return reply('この回戦は、もう始まっています。');
    if (!chosenStream(t, Number(index))) return reply('配信台は決まっていません。');
    later(announceStream(env, t, Number(index), null).catch((err) => streamFailed(env, i, err)));
    return reply({
      content: '配信台をなしに戻しました。2人には「選手連絡」で知らせます。',
      components: [row(button('配信なしで始める', `pick:${id}:${index}:none`))],
    });
  },
  async start({ env, i, id, args: [index, matchId], later }) {
    // 前に「1試合ずつ」で始めようとして失敗した印が残っていたら消す
    const me = await rpc(env, 'bot_organizer', { p_tournament_id: id, p_discord_id: user(i).id });
    await releaseNotice(env, id, 'solo', `${index}:${me}`, ALWAYS);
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

  // 1試合ずつ配信する。どれも配信するので、サイトには回戦の全試合を配信台として残す
  async solo({ env, i, id, args: [arg, matchId], later }) {
    const index = Number(arg);
    const me = await rpc(env, 'bot_organizer', { p_tournament_id: id, p_discord_id: user(i).id });
    const t = await findTournament(env, id);
    if (nextRound(t) !== index) return update('この回戦は、もう始まっているか、まだ始められません。');
    const first = chosenStream(t, index);
    if (first?.id !== matchId) return update('配信台が変わっています。もう一度選んでください。');
    await addNotices(env, id, 'solo', [`${index}:${me}`], ALWAYS);
    const started = await rpc(env, 'bot_start_round', {
      p_tournament_id: id,
      p_round_index: index,
      p_discord_id: user(i).id,
      p_streamed: openMatches(t.bracket, index).map((m) => m.id),
    });
    if (!started) return update('この回戦は、もう始まっています。');
    later(quietly(addNotices(env, id, 'live', [pairKey(first)], new Date().toISOString()).then(() => progress(env, id))));
    return update('始めました。結果が入ると、「運営連絡」に次の試合を選ぶ案内が出ます。');
  },
  async next({ env, i, id }) {
    const t = await load(env, i, id);
    const m = waitingMatch(t, i.data.values[0]);
    return modal(`live:${id}:${m.id}`, 'この試合を始める', [{
      id: 'room',
      label: 'ルームID',
      description: `${nameOf(t, m.player1Id)} vs ${nameOf(t, m.player2Id)}（送信すると始まります。まだなら空欄）`,
      value: roomIdOf(t, m),
      max_length: 50,
      required: false,
    }]);
  },

  // --- 結果の入力と修正 ---

  async fix({ env, i, id }) {
    const t = await load(env, i, id);
    const options = fixableMatches(t).map((m) => ({
      label: `${matchLabel(t.bracket, m)}: ${nameOf(t, m.player1Id)} ${m.confirmed ? scoreText(m) : 'vs'} ${nameOf(t, m.player2Id)}`.slice(0, 100),
      value: m.id,
    }));
    if (!options.length) return update('直せる試合がまだありません。');
    return update({ content: 'どの試合を直しますか？', components: selectRows(`fix1:${id}`, '試合を選ぶ', options) });
  },
  async fix1({ env, i, id }) {
    const t = await load(env, i, id);
    const m = findMatch(t.bracket, i.data.values[0]);
    if (!m) return update('試合が見つかりません。');
    const wins = winsNeeded(t, m);
    const choices = (slot) => row(
      ...Array.from({ length: wins }, (_, lost) => button(
        `${nameOf(t, m[`player${slot}Id`])} の ${wins}-${lost}`, `set:${id}:${m.id}:${slot}:${lost}`, PRIMARY,
      )),
      button('不戦勝', `set:${id}:${m.id}:${slot}:w`),
    );
    return update({
      content: `${matchLabel(t.bracket, m)}: ${bold(nameOf(t, m.player1Id))} vs ${bold(nameOf(t, m.player2Id))}\n`
        + `いまの結果: ${m.confirmed ? `${bold(nameOf(t, m.winnerId))} の勝ち ${scoreText(m)}` : 'まだ'}\n`
        + '正しい結果を選んでください。1段目が左の人、2段目が右の人の勝ちです。',
      components: [
        choices(1), choices(2),
        ...(m.confirmed ? [row(button('結果を取り消す（試合前に戻す）', `set:${id}:${m.id}:0:w`, DANGER))] : []),
      ],
    });
  },
  async set({ env, i, id, args: [matchId, slot, lost, sure], later }) {
    const before = await load(env, i, id);
    const m = findMatch(before.bracket, matchId);
    if (!m) return update('試合が見つかりません。');
    try {
      await rpc(env, 'bot_set_result', {
        p_tournament_id: id,
        p_match_id: matchId,
        p_discord_id: user(i).id,
        p_winner_id: slot === '0' ? null : m[`player${slot}Id`],
        p_loser_games: lost === 'w' ? null : Number(lost),
        p_allow_clear: sure === 'y',
      });
    } catch (err) {
      if (err.code !== NEEDS_CONFIRM) throw err;
      return update({
        content: `⚠️ ${err.message}\n取り消された試合は、もう一度やり直しになります。それでも直しますか？`,
        components: [row(button('直す', `set:${id}:${matchId}:${slot}:${lost}:y`, DANGER))],
      });
    }
    later(announceFix(env, before, matchId));
    return update('直しました。まもなくチャンネルに出ます。');
  },

  // 「結果が違う」と言われた試合を、直さずに解決済みにする。運営メニューの一覧と、連絡の投稿のボタンから来る
  async okresult({ env, i, id, args: [matchId], later }) {
    const t = await load(env, i, id);
    const m = findMatch(t.bracket, i.data.values?.[0] ?? matchId);
    if (!disputesOf(t).includes(m)) return update('この試合の「結果が違う」は、もう解決しています。');
    const first = await rpc(env, 'bot_claim_notice', { p_tournament_id: id, p_kind: 'dispute_ok', p_target: m.id });
    if (first) later(quietly(sendToRoom(env, t, m, disputeOkMessage(t, m))));
    return update(`${bold(nameOf(t, m.player1Id))} vs ${bold(nameOf(t, m.player2Id))} は、いまの結果のままにしました。2人に知らせます。`);
  },

  // --- 不戦勝の申請への返事 ---

  woyes: (ctx) => resolveWalkover(ctx, true),
  wono: (ctx) => resolveWalkover(ctx, false),

  // --- 確定と中止 ---

  async finish({ env, i, id, args: [sure], later }) {
    if (!sure) {
      const t = await load(env, i, id);
      const note = allDecided(t) && disputeNote(t);
      if (note) {
        return reply({
          content: `${note.trim()}\n\nこのまま確定しますか？`,
          components: [row(button('このまま確定する', `finish:${id}:y`, DANGER), button('運営メニュー', `manage:${id}`))],
        });
      }
    }
    await rpc(env, 'bot_finish_tournament', { p_tournament_id: id, p_discord_id: user(i).id });
    later(progress(env, id));
    return (sure ? update : reply)('結果を確定しました。まもなく結果発表が出ます。');
  },

  async delete({ env, i, id }) {
    const t = await load(env, i, id);
    return update({
      content: `${bold(t.name)} を中止しますか？\n`
        + `エントリー（${t.entrants.length}人）とサイトの記録、専用のチャンネルが消えます。**元には戻せません。**`,
      components: [row(button('中止して消す', `deleteok:${id}`, DANGER))],
    });
  },
  async deleteok({ env, i, id, later }) {
    const t = await findTournament(env, id);
    const channelId = await rpc(env, 'bot_delete_tournament', {
      p_tournament_id: id, p_discord_id: user(i).id,
    });
    later(closeLobby(env, t));
    if (channelId) {
      later(deleteChannels(env, i.guild_id, id, channelId).catch((err) => {
        console.error(err);
        return editReply(env, i, {
          content: '大会は中止しましたが、チャンネルを消せませんでした。お手数ですが、手で消してください。',
          components: [],
        });
      }));
    }
    return update('大会を中止しました。まもなくチャンネルも消えます。');
  },
};

// 運営のチャンネルを、運営にだけ見せる。できなければ、管理者に手で直してもらう
async function setAccess(env, i, t, discordId, isOrganizer, done) {
  try {
    await setOrganizerAccess(env, i.guild_id, t, discordId, isOrganizer);
  } catch (err) {
    console.error(err);
    await editReply(env, i, {
      content: `${done}\n⚠️ ただし、「運営連絡」などのチャンネルの権限を変えられませんでした。`
        + 'サーバーの管理者に、ボットの「ロールの管理」の権限を確かめてもらうか、チャンネルの権限を手で変えてもらってください。',
      components: [],
    });
  }
}

// この大会のチャンネルとロールを消し、空になったカテゴリも消す
async function deleteChannels(env, guildId, id, channelId) {
  const channels = await listChannels(env, guildId);
  const made = channelsOf(env, channels, id);
  const roleId = memberRoleOf(made);
  if (roleId) await quietly(discord(env, 'DELETE', `/guilds/${guildId}/roles/${roleId}`));
  const ids = [...new Set([channelId, ...made.map((c) => c.id)])];
  const remove = (list) => Promise.all(list.map((c) => discord(env, 'DELETE', `/channels/${c}`)));
  await remove(ids);
  await remove(emptiedCategories(channels, ids).map((c) => c.id));
}

function waitingMatch(t, matchId) {
  const match = waitingMatches(t).find((m) => m.id === matchId);
  if (!match) throw new UserError('この試合は、もう始まっているか、結果が出ています。');
  return match;
}

const NEEDS_CONFIRM = '55006'; // bot_set_result が「先の試合も消える」ときに返す番号

function settingsMenu(t) {
  return {
    content: `${bold(t.name)}\n`
      + '試合の本数や3位決定戦は、運営メニューの「ルールを変える」から変えられます。',
    components: [row(
      button(t.status === 'recruiting' ? '大会名・日時・定員・配信を変える' : '大会名・配信を変える', `edit:${t.id}`, PRIMARY),
    )],
  };
}

const streamFailed = (env, i, err) => {
  console.error(err);
  return editReply(env, i, { content: '配信台のお知らせを出せませんでした。少し待ってから、もう一度選んでください。', components: [] });
};

export const modals = {
  // 配信台とルームID
  async stream({ env, i, id, args: [matchId], later }) {
    const t = await load(env, i, id);
    const m = findMatch(t.bracket, matchId);
    const index = m ? roundIndexOf(t.bracket, m) : -1;
    if (nextRound(t) !== index || !openMatches(t.bracket, index).includes(m)) return reply('この回戦は、もう始まっています。');
    const room = modalValues(i).room.trim();
    if (m === chosenStream(t, index) && room === roomIdOf(t, m)) return reply('もう、そのように決まっています。');
    later(announceStream(env, t, index, m, room).catch((err) => streamFailed(env, i, err)));
    return reply({
      content: `配信台を ${bold(nameOf(t, m.player1Id))} vs ${bold(nameOf(t, m.player2Id))} に決めました。「選手連絡」に出します。`
        + `${room ? '' : '\nルームIDは、同じ試合をもう一度選ぶと入れられます。'}`,
      components: [row(button('この配信台で始める', `pick:${id}:${index}:${m.id}`, PRIMARY))],
    });
  },

  // 1試合ずつ配信する回戦の、次の試合
  async live({ env, i, id, args: [matchId], later }) {
    const t = await load(env, i, id);
    const m = waitingMatch(t, matchId);
    later(startNext(env, t, m, modalValues(i).room.trim()).catch((err) => {
      console.error(err);
      return editReply(env, i, '試合を始められませんでした。少し待ってから、もう一度選んでください。');
    }));
    return reply(`${bold(nameOf(t, m.player1Id))} vs ${bold(nameOf(t, m.player2Id))} を始めます。まもなく2人に通知が届きます。`);
  },

  async edit({ env, i, id, later }) {
    const input = modalValues(i);
    const t = await load(env, i, id);
    const settings = readChanges(t, input);
    if (typeof settings === 'string') return inputProblem(settings, input, `editretry:${id}`);
    if (!Object.keys(settings).length) return reply('変わったところはありませんでした。');
    try {
      await rpc(env, 'bot_update_tournament', { p_tournament_id: id, p_discord_id: user(i).id, p_settings: settings });
    } catch (err) {
      if (err instanceof UserError) return inputProblem(err.message, input, `editretry:${id}`);
      throw err;
    }
    later(afterEdit(env, i, id, settings));
    const note = (settings.date || settings.entry_deadline)
      && tightNote(settings.date ?? t.date, settings.entry_deadline ?? t.entry_deadline);
    return reply(`大会の情報を変えました。${note ? `\n⚠️ ${note}` : ''}`);
  },

};

// ルールの投稿を書き換えて、参加者に知らせる
async function applyRules(env, i, id, now) {
  let t;
  let channelId;
  try {
    t = await findTournament(env, id);
    channelId = await saveRules(env, i, t, now.values);
  } catch (err) {
    console.error(err);
    // 書いた文章が消えてしまわないように、画面を戻す
    await editReply(env, i, sheet({ id, ...now, warning: 'ルールを変えられませんでした。少し待ってから、もう一度押してください。' }));
    return;
  }
  const written = writtenText(now.values);
  await quietly(refreshEntryMessage(env, id)); // 「形式」に本数が載っている
  await quietly(send(env, t, 'news', rulesNotice(channelId)));
  await editReply(env, i, {
    content: `ルールを変えました。 → <#${channelId}>${written ? '\n書いた文章をAIが点検して、迷いそうなところを「運営連絡」に出します。' : ''}`, embeds: [], components: [],
  });
  await quietly(reviewRules(env, t, rulesText(t, now.values), written));
}

async function afterEdit(env, i, id, settings) {
  await refreshEntryMessage(env, id);
  const t = await findTournament(env, id);
  await refreshLobby(env, t);
  if (settings.date || settings.entry_deadline) {
    await quietly(findPlaces(env, t).then((at) => send(env, t, 'news', rescheduledMessage(t, at))));
  }
  if (settings.stream_url !== undefined) await quietly(saveStreamUrl(env, i, t));
  if (settings.stream_url?.trim() && t.status !== 'finished') await quietly(send(env, t, 'news', streamUrlMessage(t)));
  if (settings.name) await quietly(renameChannels(env, i.guild_id, t));
}

async function resolveWalkover({ env, i, id, args: [requestId], later }, approve) {
  const t = await load(env, i, id);
  await rpc(env, 'bot_resolve_walkover', {
    p_request_id: requestId, p_discord_id: user(i).id, p_approve: approve,
  });
  const request = t.walkovers.find((x) => x.id === requestId);
  if (approve) later(announceResult(env, id, request.match_id));
  else later(quietly(sendToRoom(env, t, findMatch(t.bracket, request.match_id), walkoverDeniedMessage(t, request.requester_id))));
  return update(`${bold(nameOf(t, request.requester_id))} の不戦勝を${approve ? '認めました' : '認めませんでした'}。`);
}
