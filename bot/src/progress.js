// 大会を時刻と結果に合わせて進める（締切・案内・回戦・催促・結果発表）。
//
// 1分ごとの定期処理と、結果が入った直後の両方から呼ばれる。どちらも「いまの状態を見て、
// まだ送っていない案内を送る」だけなので、重なっても、途中で失敗しても、次の回で追いつく。

import { addNotices, rpc, findTournament, activeTournaments, releaseNotice, noticeKey, noticeTargets, ALWAYS } from './db.js';
import { discord, message } from './discord.js';
import {
  allDecided, buildBracket, chosenStream, findMatch, isSolo, isWaiting, nextRound, openMatches, pairKey, roomIdOf, soloStart, threadOf,
} from './bracket.js';
import {
  entryMessage, tooFewMessage, bracketMessage, prestartMessage, readyMessage, roundMessage,
  remindPlayersMessage, remindOrganizersMessage, decidedMessage, finishedMessage, resultMessage, fixMessage,
  streamMessage, nextMessage, liveMessage, noRoomsMessage, matchRoomMessage, resultRoomMessage,
  walkoverStaffMessage, nudgeMessage,
} from './messages.js';
import { findPlaces } from './channels.js';
import { openRooms, setRoomId, MAX_ROOMS } from './rooms.js';
import { cleanup } from './cleanup.js';
import { announceInLobby, refreshLobby } from './lobby.js';
import { answerQuestions } from './questions.js';

const UNKNOWN_CHANNEL = 10003; // Discordのエラー番号
const MINUTE = 60 * 1000;
const PRESTART = 30 * MINUTE;
const REMIND = { remind_players: 20 * MINUTE, remind_organizers: 30 * MINUTE }; // DBの bot_due_reminders と同じ
// 運営の操作を待っているあいだ、もう一度知らせるまでの分数
const NUDGE = { ready: [10, 30], next: [10, 30], walkover: [5, 15], decided: [30, 24 * 60] };

// 案内の種類 → 出すチャンネルの役割（channels.js）
const PLACE = {
  bracket: 'news', prestart: 'notice', round: 'notice', stream: 'notice', finished: 'news',
  too_few: 'staff', ready: 'staff', remind_organizers: 'staff', decided: 'staff', no_rooms: 'staff', next: 'staff',
  nudge: 'staff',
};

// Cloudflareの無料枠では、1回の処理で外とやりとりできるのは50回まで。
// 超えると途中で止まるので、1回に進める量を抑えて残りは次の1分に回す
const MAX_BUSY = 2; // 締切の処理は、1つで20回近くやりとりする
const MAX_REMINDERS = 16; // 1件で2回やりとりする
const FEW_REMINDERS = 4; // これより多く催促した回は、質問に答えるのを次の回にする

export async function tick(env, now = new Date()) {
  const list = await activeTournaments(env, now);
  let busy = 0;
  for (const t of list) {
    if (busy >= MAX_BUSY) return;
    try {
      const quota = { rooms: busy ? 0 : MAX_ROOMS };
      if (await advance(env, t, now, quota)) busy += 1;
      if (quota.used) return; // 部屋を作った回は、それだけで終える
    } catch (err) {
      console.error(t.id, err); // 1つの大会の失敗で、ほかの大会を止めない
    }
  }
  if (busy) return;
  const reminded = await remind(env, list, now);
  if (now.getUTCMinutes() === 0) await cleanup(env, now); // 片づけは1時間に1回で足りる
  else if (reminded <= FEW_REMINDERS) await answerQuestions(env, list, now);
}

export async function progress(env, id, rooms = MAX_ROOMS) {
  try {
    const t = await findTournament(env, id);
    if (t?.discord && !t.discord.channel_deleted_at) await advance(env, t, new Date(), { rooms });
  } catch (err) {
    console.error(id, err); // 次の定期処理でやり直される
  }
}

// 何か進めたら true。quota.rooms は、この回に作ってよい部屋の数
async function advance(env, t, now, quota) {
  if (t.status === 'recruiting') return new Date(t.entry_deadline) <= now && close(env, t);
  if (t.status === 'finished') {
    const sent = await notify(env, t, 'finished', '', t.finished_at, finishedMessage);
    return await announceInLobby(env, t) || sent;
  }
  if (!t.bracket) return false;

  let did = false;
  const started = t.rounds.filter((r) => r.started_at);
  const date = new Date(t.date);

  if (!started.length) {
    did = await notify(env, t, 'bracket', '', ALWAYS, bracketMessage) || did;
    if (now >= date - PRESTART && now < date) {
      did = await notify(env, t, 'prestart', '', t.date, prestartMessage) || did;
    }
  }
  for (const round of started) {
    if (openMatches(t.bracket, round.round_index).length && !justStarted(t, round, now)) {
      const sent = await notify(env, t, 'round', String(round.round_index), round.started_at,
        (_env, _t, at) => roundMessage(env, t, round, at));
      did = await makeRooms(env, t, round, quota) || sent || did;
    }
  }
  const asks = asksOf(env, t, now);
  for (const { kind, target, baseAt, build } of asks) did = await notify(env, t, kind, target, baseAt, build) || did;
  return did || nudge(env, t, now, asks); // ほかに進めるものが無い回にだけ
}

// 1試合ずつの回戦を始めた直後で、最初の試合の印がまだ付いていない（次の回に任せる）
const justStarted = (t, round, now) => isSolo(t, round) && !startedCount(t, round)
  && now - new Date(round.started_at) < MINUTE;

// いま運営にしてもらうこと。済むまで大会が先に進まない
function asksOf(env, t, now) {
  const asks = t.rounds.filter((r) => r.started_at && !justStarted(t, r, now)).flatMap((r) => askNext(env, t, r));
  const next = nextRound(t);
  if (next !== null) {
    // 回戦の組み合わせが埋まったら、すぐ運営に配信台を選んでもらう。
    // 1回戦は開始時刻より前に埋まるので、時刻になったら始めるボタンをもう一度出す
    const early = next === 0 && now < new Date(t.date);
    asks.push({
      kind: 'ready', target: String(next), baseAt: next === 0 && !early ? t.date : ALWAYS,
      build: () => readyMessage(env, t, next, early), early,
    });
  }
  if (allDecided(t)) asks.push({ kind: 'decided', target: '', baseAt: ALWAYS, build: decidedMessage });
  return asks;
}

// 運営が気づいていないかもしれないので、もう一度知らせる。1回に1つまで。
// 数えるのは元の案内を送った時刻から。base_at に入れるので、案内を出し直したときは、また最初から数える
async function nudge(env, t, now, asks) {
  const waiting = asks.filter((x) => !x.early)
    .map((x) => ({ ...x, since: t.sentAt.get(noticeKey(x.kind, x.target, x.baseAt)) }));
  for (const x of t.walkovers) {
    const match = findMatch(t.bracket, x.match_id);
    if (!match || match.confirmed) continue;
    const player = (id) => t.entrants.find((e) => e.id === id);
    const opponent = player(match.player1Id === x.requester_id ? match.player2Id : match.player1Id);
    waiting.push({
      kind: 'walkover', target: x.id, since: x.created_at,
      build: (_env, _t, at) => walkoverStaffMessage(t, match, x.id, player(x.requester_id), opponent, at),
    });
  }
  for (const { kind, target, since, build } of waiting) {
    const step = since && NUDGE[kind].filter((minutes) => now - new Date(since) >= minutes * MINUTE).at(-1);
    if (step && await notify(env, t, 'nudge', `${kind}:${target}:${step}`, since,
      (...args) => nudgeMessage(build(...args)))) return true;
  }
  return false;
}

// その回戦で、1試合ずつ始めた回数（結果の修正でやり直した分も数える）
const startedCount = (t, round) => t.bracket.rounds[round.round_index].matches
  .reduce((n, m) => n + noticeTargets(t, 'live', m.id).length, 0);

// 1試合ずつ配信する回戦で、始まっている試合が終わったら、次の試合を運営に選んでもらう
function askNext(env, t, round) {
  const open = openMatches(t.bracket, round.round_index);
  if (!open.length || !open.every((m) => isWaiting(t, m))) return [];
  return [{
    kind: 'next', target: `${round.round_index}:${startedCount(t, round)}:${open.length}`, baseAt: ALWAYS,
    build: () => nextMessage(env, t, round.round_index),
  }];
}

// 順番が来た試合を始める
export async function startNext(env, t, match, room) {
  await setRoomId(env, t, match, room); // 部屋の最初の投稿に載るように、先に入れる
  await addNotices(env, t.id, 'live', [pairKey(match)], new Date().toISOString());
  await send(env, t, 'notice', liveMessage(t, match, room)).catch((err) => console.error(err)); // 部屋でも知らせる
  await progress(env, t.id);
}

// 試合ごとの部屋を作る。権限が足りなければ運営に知らせ、直るまで数分おきに試す
async function makeRooms(env, t, round, quota) {
  if (!quota.rooms) return false;
  try {
    const made = await openRooms(env, t, round, quota.rooms);
    quota.rooms -= made;
    if (made) quota.used = true;
    return made > 0;
  } catch (err) {
    console.error(t.id, err);
    quota.rooms = 0;
    quota.used = true;
    if (err.status === 403) await notify(env, t, 'no_rooms', '', ALWAYS, noRoomsMessage);
    return true;
  }
}

// 締め切って対戦表を作る
async function close(env, t) {
  if (t.entrants.length < 2) {
    const sent = await notify(env, t, 'too_few', '', t.entry_deadline, tooFewMessage);
    if (sent) await Promise.all([refreshEntryMessage(env, t.id, t.places), refreshLobby(env, t)]);
    return sent;
  }
  const { seeds, bracket } = await buildBracket(env, t);
  // 表を作る間にエントリーが動いていたら失敗する。次の1分で作り直す
  await rpc(env, 'bot_start_tournament', { p_tournament_id: t.id, p_seeds: seeds, p_bracket: bracket });
  await Promise.all([refreshEntryMessage(env, t.id), refreshLobby(env, t)]);
  await progress(env, t.id);
  return true;
}

// 開始から20分で選手に（それぞれの試合の部屋で）、30分で運営に（1つの投稿にまとめて）知らせる。催促した試合の数を返す
async function remind(env, list, now) {
  // 1試合ずつ配信する回戦では、その試合が始まったときから数える（DBは回戦の開始から数える）
  const isDue = (d) => {
    const t = list.find((x) => x.id === d.tournament_id);
    const match = findMatch(t?.bracket, d.match_id);
    const startedAt = match && soloStart(t, match);
    return match && startedAt !== null && !(now - startedAt < REMIND[d.kind]);
  };
  const due = (await rpc(env, 'bot_due_reminders', {})).filter(isDue).slice(0, MAX_REMINDERS);
  for (const t of list) {
    const rows = (kind) => due.filter((d) => d.tournament_id === t.id && d.kind === kind)
      .map((d) => [kind, d.match_id, d.started_at]);
    for (const notice of rows('remind_players')) {
      const match = findMatch(t.bracket, notice[1]);
      try {
        await post(env, t, [notice], () => remindPlayersMessage(t, match), match);
      } catch (err) {
        console.error(t.id, err); // 1つの部屋に出せなくても、ほかの部屋には出す
      }
    }
    const late = rows('remind_organizers');
    if (!late.length) continue;
    try {
      await post(env, t, late, (claimed) => remindOrganizersMessage(env, t,
        claimed.map(([, matchId]) => findMatch(t.bracket, matchId))));
    } catch (err) {
      console.error(t.id, err);
    }
  }
  return due.length;
}

// ---------------------------------------------------------------------------
// 案内の投稿。先に「送る権利」を取り、取れたものだけを送る（二重に送らないため）
// ---------------------------------------------------------------------------

async function notify(env, t, kind, target, baseAt, build) {
  if (t.notices.has(noticeKey(kind, target, baseAt))) return false;
  return post(env, t, [[kind, target, baseAt]], (_claimed, at) => build(env, t, at));
}

// room を渡すと、その試合の部屋に出す
async function post(env, t, notices, build, room = null) {
  const claimed = [];
  try {
    for (const notice of notices) {
      const [kind, target, baseAt] = notice;
      const mine = await rpc(env, 'bot_claim_notice', {
        p_tournament_id: t.id, p_kind: kind, p_target: target, p_base_at: baseAt,
      });
      if (mine) claimed.push(notice);
    }
    if (!claimed.length) return false;
    const payload = build(claimed, await findPlaces(env, t));
    if (room) await sendToRoom(env, t, room, payload);
    else await send(env, t, PLACE[notices[0][0]], payload);
    return true;
  } catch (err) {
    // チャンネルが手で消されていたら、送り直しても届かないのであきらめる
    if (err.code !== UNKNOWN_CHANNEL) {
      await Promise.all(claimed.map((notice) => releaseNotice(env, t.id, ...notice)));
    }
    throw err;
  }
}

// 配信台を決める・ルームIDを変える（match が null なら、なしに戻す）。「選手連絡」に出す
export async function announceStream(env, t, index, match, room = '') {
  const old = chosenStream(t, index);
  const dropped = old && old !== match ? old : null;
  const build = () => streamMessage(t, match, room, dropped);
  if (match && match !== old) await post(env, t, [['stream', match.id, ALWAYS]], build);
  else await send(env, t, 'notice', build());
  if (match) await setRoomId(env, t, match, room);
  if (dropped) await forgetStream(env, t, dropped);
}

const forgetStream = (env, t, match) => Promise.all([
  releaseNotice(env, t.id, 'stream', match.id, ALWAYS), setRoomId(env, t, match, ''),
]);

// 試合の部屋に出す。部屋が無ければ「選手連絡」に出す
export async function sendToRoom(env, t, match, payload) {
  const thread = threadOf(t, match);
  return thread ? discord(env, 'POST', `/channels/${thread}/messages`, message(payload)) : send(env, t, 'notice', payload);
}

// 結果をチャンネルに出し、回戦が終わっていれば次へ進める。投稿に失敗しても結果は入っている
export async function announceResult(env, id, matchId) {
  try {
    const t = await findTournament(env, id);
    const match = findMatch(t.bracket, matchId);
    await send(env, t, 'result', resultMessage(t, match));
    if (threadOf(t, match)) await sendToRoom(env, t, match, resultRoomMessage(t, match));
  } catch (err) {
    console.error(err);
  }
  await progress(env, id);
}

// 運営が結果を直したあと。before は直す前の大会
export async function announceFix(env, before, matchId) {
  const { id } = before;
  try {
    const t = await findTournament(env, id);
    const match = findMatch(t.bracket, matchId);

    // 始まっている回戦で、相手が変わった・結果が消えた試合。回戦の案内はもう出たあとなので、ここで知らせる
    const replay = t.rounds.filter((r) => r.started_at)
      .flatMap((r) => openMatches(t.bracket, r.round_index))
      .filter((m) => {
        const old = findMatch(before.bracket, m.id);
        return m.id !== matchId
          && (old.confirmed || old.player1Id !== m.player1Id || old.player2Id !== m.player2Id);
      });

    // もう一度必要になる案内は、送った記録を消しておく（条件がそろえば、また送られる）
    const next = nextRound(t);
    const moved = await dropMovedStream(env, before, t);
    const again = t.bracket.rounds.flatMap((r) => r.matches).filter((m) => m.id === matchId || !m.confirmed)
      .flatMap((m) => [['dispute', m.id], ['dispute_ok', m.id]]);
    if (!allDecided(t)) again.push(['decided', '']);
    t.bracket.rounds.forEach((_, index) => { if (index !== next || moved) again.push(['ready', String(index)]); });
    await Promise.all(again.filter(([kind, target]) => t.notices.has(noticeKey(kind, target, ALWAYS)))
      .map(([kind, target]) => releaseNotice(env, id, kind, target, ALWAYS)));

    await send(env, t, 'result', fixMessage(env, t, match, replay));
    // やり直しになった試合。ルームIDは聞き直す。相手が変わった試合の部屋は、このあと新しくできる
    for (const m of [match, ...replay].filter((x) => !x.confirmed)) {
      if (roomIdOf(t, m)) await setRoomId(env, t, m, '');
      if (threadOf(t, m)) await sendToRoom(env, t, m, matchRoomMessage(t, m, ''));
    }
    if (t.status === 'finished') await Promise.all([send(env, t, 'news', finishedMessage(env, t)), refreshLobby(env, t)]);
  } catch (err) {
    console.error(id, err);
  }
  await progress(env, id, 4); // 直すのに何度もやりとりしたので、作る部屋は少なめにする
}

// 次の回戦の配信台を決めたあとで、その試合の相手が変わった。決め直してもらう
async function dropMovedStream(env, before, t) {
  const index = nextRound(before);
  const old = index === null ? null : chosenStream(before, index);
  if (!old) return false;
  const now = findMatch(t.bracket, old.id);
  if (now.player1Id === old.player1Id && now.player2Id === old.player2Id) return false;
  await forgetStream(env, t, old);
  await send(env, t, 'notice', streamMessage(t, null, '', old));
  return true;
}

export async function send(env, t, role, payload) {
  const at = await findPlaces(env, t);
  return discord(env, 'POST', `/channels/${at[role]}/messages`, message(payload));
}

// エントリーの投稿を今の状態に直す。失敗しても、エントリー自体は済んでいるので止めない。
// places は、投稿先（findPlaces）がもう分かっているとき
export async function refreshEntryMessage(env, id, places) {
  try {
    const t = await findTournament(env, id);
    if (!t?.discord?.entry_message_id) return;
    const path = `/channels/${t.discord.channel_id}/messages/${t.discord.entry_message_id}`;
    await discord(env, 'PATCH', path, message(entryMessage(env, t, await (places ?? findPlaces(env, t)))));
  } catch (err) {
    console.error(err);
  }
}
