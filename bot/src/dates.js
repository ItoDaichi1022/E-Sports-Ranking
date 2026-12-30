// 日時の部品。選ぶのも表示も日本時間で扱う。
//
// 選んでいる途中の日時は「202701152100」（年月日と時分）の文字で持つ。日付がまだなら「2100」。

const JST = 9 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const WEEKDAYS = '日月火水木金土';
const pad = (n) => String(n).padStart(2, '0');

const inJst = (date) => new Date(new Date(date).getTime() + JST); // getUTC〜 で日本時間が読める

// Date や文字の日時 → 「202701152100」
export function toStamp(date) {
  const d = inJst(date);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
}

export const dayOf = (stamp) => stamp.slice(0, -4);
export const hourOf = (stamp) => stamp.slice(-4, -2);
export const minuteOf = (stamp) => stamp.slice(-2);

// 「202701152100」→ Date
export function fromStamp(stamp) {
  const [year, month, day, hour, minute] = [[0, 4], [4, 6], [6, 8], [8, 10], [10, 12]].map((r) => Number(stamp.slice(...r)));
  return new Date(Date.UTC(year, month - 1, day, hour, minute) - JST);
}

// 日付（「20270115」）を n 日ずらす
export const addDays = (day, n) => dayOf(toStamp(new Date(fromStamp(`${day}0000`).getTime() + n * DAY)));

// 「1/15（金）」
export function dayLabel(day) {
  const d = inJst(fromStamp(`${day}0000`));
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${WEEKDAYS[d.getUTCDay()]}）`;
}

// 「2027/1/15 21:00」
export function jstText(iso) {
  const d = inJst(iso);
  return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()} ${d.getUTCHours()}:${pad(d.getUTCMinutes())}`;
}

// Discordの日時表示。見る人の端末に合わせて「2027年1月15日金曜日 21:00」のように出る
export function discordTime(iso, style = 'F') {
  return `<t:${Math.floor(new Date(iso).getTime() / 1000)}:${style}>`;
}
