// 開催日時と締切を選ぶ画面（作成と編集で共通）。
//
// Discordにカレンダーの部品は無いので、日付・時・分を一覧から選んでもらう。選んでいる途中の
// 内容は、ボタンと選択欄の custom_id に持つ（どこにも保存しない）。形は
// 「when:大会ID（作成中は空）:操作:段階:日付のページ:開催日時:締切」。段階は s が開催日時、d が締切。

import { button, row, select, PRIMARY } from './discord.js';
import {
  addDays, dayLabel, dayOf, discordTime, fromStamp, hourOf, minuteOf, toStamp,
} from './dates.js';

const PAGE = 25; // 選択欄1つに入る数（Discordの決まり）
const LAST_PAGE = 13; // およそ1年先まで
const HOURS = Array.from({ length: 24 }, (_, n) => String(n).padStart(2, '0'));
const MINUTES = Array.from({ length: 12 }, (_, n) => String(n * 5).padStart(2, '0'));

const today = () => dayOf(toStamp(new Date()));

export const newDates = () => ({ step: 's', page: 0, start: '2100', deadline: '' });

export function datesOf(t) {
  const start = toStamp(t.date);
  const ahead = Math.round((fromStamp(`${dayOf(start)}0000`) - fromStamp(`${today()}0000`)) / 86400000);
  return {
    step: 's', page: Math.min(Math.max(Math.floor(ahead / PAGE), 0), LAST_PAGE), start, deadline: toStamp(t.entry_deadline),
  };
}

// 締切のはじめの値は開始の3時間前。もう過ぎていれば10分前
function defaultDeadline(start) {
  const before = (minutes) => new Date(fromStamp(start) - minutes * 60000);
  return toStamp(before(180) > new Date() ? before(180) : before(10));
}

const KEY = { s: 'start', d: 'deadline' };

// 操作のあとの状態。value は選択欄で選んだ値
export function applyChoice([action, step, page, start, deadline], value) {
  const state = { step, page: Number(page), start, deadline };
  const stamp = state[KEY[step]];
  if (action === 'day') state[KEY[step]] = value + stamp.slice(-4);
  if (action === 'hour') state[KEY[step]] = dayOf(stamp) + value + minuteOf(stamp);
  if (action === 'minute') state[KEY[step]] = dayOf(stamp) + hourOf(stamp) + value;
  if (action === 'next') state.page = Math.min(state.page + 1, LAST_PAGE);
  if (action === 'prev') state.page = Math.max(state.page - 1, 0);
  if (action === 'back') state.step = 's';
  if (action === 'deadline') {
    state.step = 'd';
    if (!deadline || deadline >= start) state.deadline = defaultDeadline(start);
  }
  return state;
}

// extra は、下に足すボタン。done は最後のボタンの文字
export function datesPanel(id, state, { done, extra = [], embeds = [], problem = '' }) {
  const { step, page, start, deadline } = state;
  const stamp = state[KEY[step]];
  const customId = (action) => ['when', id, action, step, page, start, deadline].join(':');
  const choices = (action, placeholder, values, chosen, label) => row(select(customId(action), placeholder,
    values.map((value) => ({ label: label(value), value, ...(value === chosen ? { default: true } : {}) }))));

  let days;
  if (step === 's') {
    days = Array.from({ length: PAGE }, (_, n) => addDays(today(), page * PAGE + n));
  } else {
    // 締切は、今日から開催日まで（長ければ開催日に近い25日ぶん）
    days = Array.from({ length: PAGE }, (_, n) => addDays(dayOf(start), n - PAGE + 1)).filter((d) => d >= today());
    if (!days.length) days = [dayOf(start)];
  }
  const day = dayOf(stamp);
  // 編集では、5分きざみでない時刻がもう入っていることがある
  const minutes = MINUTES.includes(minuteOf(stamp)) ? MINUTES : [minuteOf(stamp), ...MINUTES];
  const show = (s) => (dayOf(s) ? discordTime(fromStamp(s)) : 'まだ選んでいません');

  return {
    content: [
      ...(problem ? [`⚠️ ${problem}`] : []),
      `**${step === 's' ? '開催日時' : 'エントリーの締切'}を選んでください。**（日本時間）`,
      `開催日時: ${show(start)}`,
      ...(step === 'd' ? [`エントリーの締切: ${show(deadline)}`] : []),
    ].join('\n'),
    embeds,
    components: [
      choices('day', day ? `日付（いまは ${dayLabel(day)}）` : '日付を選ぶ', days, day, dayLabel),
      choices('hour', '時', HOURS, hourOf(stamp), (h) => `${Number(h)}時`),
      choices('minute', '分', minutes, minuteOf(stamp), (m) => `${m}分`),
      row(...(step === 's' ? [
        ...(page > 0 ? [button('前の日付', customId('prev'))] : []),
        ...(page < LAST_PAGE ? [button('次の日付', customId('next'))] : []),
        ...extra,
        { ...button('締切を選ぶ', customId('deadline'), PRIMARY), disabled: !day },
      ] : [
        button('開催日時に戻る', customId('back')),
        ...extra,
        button(done, customId('done'), PRIMARY),
      ])),
    ],
  };
}
