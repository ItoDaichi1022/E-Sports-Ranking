// 試合ごとの部屋。「試合・結果」の中に、2人だけが入るスレッドを作る。
//
// ルームIDを伝えるのも、結果の報告も、この中でする。運営は呼ばないので、運営の一覧には並ばない
// （「スレッドの管理」の権限で、必要なときだけ開ける）。
//
// どの試合の部屋か・ルームIDは、案内を送った記録（bot_notices）に一緒に残す。target の形は
//   thread    試合ID:選手1:選手2            作りはじめた印（base_at は時刻）
//   thread_id 試合ID:選手1:選手2:スレッドID
//   room      試合ID:ルームID
// 結果の修正で相手が変わると、選手の並びが合わなくなるので、新しい部屋ができる。

import {
  addNotices, noticeTargets, releaseNotice, rpc, ALWAYS,
} from './db.js';
import { discord, message } from './discord.js';
import { isWaiting, matchLabel, openMatches, pairKey, roomIdOf, threadOf } from './bracket.js';
import { nameOf, matchRoomMessage } from './messages.js';
import { findPlaces } from './channels.js';

const PRIVATE_THREAD = 12;
export const MAX_ROOMS = 16; // 1回に作る数。1部屋で2回やりとりするので、50回に収まる数にする
const AT_ONCE = 8;
const MINUTE = 60 * 1000;
const CLAIM = 3 * MINUTE;

// ルームIDを覚える。空なら忘れる
export async function setRoomId(env, t, m, text) {
  await Promise.all(noticeTargets(t, 'room', m.id).filter((old) => old !== text)
    .map((old) => releaseNotice(env, t.id, 'room', `${m.id}:${old}`, ALWAYS)));
  if (text) {
    await rpc(env, 'bot_claim_notice', {
      p_tournament_id: t.id, p_kind: 'room', p_target: `${m.id}:${text}`, p_base_at: ALWAYS,
    });
  }
}

// まだ部屋の無い試合に、部屋を作る。作った数を返す（残りは次の1分）。配信の順番待ちの試合には、まだ作らない
export async function openRooms(env, t, round, max, now = new Date()) {
  // 作っている途中で止まったら、数分後にやり直す。同じ時間帯の印は1つしか取れないので、重ならない
  const busy = (m) => [...t.notices].some((key) => {
    const [kind, target, baseAt] = key.split('|');
    return kind === 'thread' && target === pairKey(m) && now - new Date(baseAt) < CLAIM + MINUTE;
  });
  const waiting = openMatches(t.bracket, round.round_index)
    .filter((m) => !threadOf(t, m) && !busy(m) && !isWaiting(t, m)).slice(0, max);
  if (!waiting.length) return 0;

  const baseAt = new Date(Math.floor(now / CLAIM) * CLAIM).toISOString();
  const mine = new Set(await addNotices(env, t.id, 'thread', waiting.map(pairKey), baseAt));
  const todo = waiting.filter((m) => mine.has(pairKey(m)));
  const { result } = await findPlaces(env, t);
  for (let i = 0; i < todo.length; i += AT_ONCE) {
    const done = await Promise.allSettled(todo.slice(i, i + AT_ONCE).map(async (m) => {
      const thread = await discord(env, 'POST', `/channels/${result}/threads`, {
        name: `${matchLabel(t.bracket, m)} ${nameOf(t, m.player1Id)} vs ${nameOf(t, m.player2Id)}`.slice(0, 100),
        type: PRIVATE_THREAD,
        auto_archive_duration: 1440, // 1日使われなければ、一覧から消える
        invitable: false,
      });
      // メンションされた人が、この部屋に入る
      await discord(env, 'POST', `/channels/${thread.id}/messages`, message(matchRoomMessage(t, m, roomIdOf(t, m))));
      return `${pairKey(m)}:${thread.id}`;
    }));
    const made = done.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    if (made.length) await addNotices(env, t.id, 'thread_id', made, ALWAYS);
    const failed = done.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
  }
  return todo.length;
}
