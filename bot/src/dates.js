// 日時の読み取り。入力も表示も日本時間で扱う。

const JST = 9 * 60 * 60 * 1000;
const HALF_YEAR = 183 * 24 * 60 * 60 * 1000;

// 「1/15 21:00」「2027/1/15 21:00」「1月15日(金) 21時」などを Date にする。読めなければ null。
//
// 日付を省いた「18:00」は baseDate と同じ日として読む（締切の欄で使う）。
// 年を省いたときは今年として読み、過ぎていれば来年を試す。ただし来年にするのは
// 半年以内に来る日付だけ ── 昨日の日付を打ち間違えたのを、1年先の大会にしないため。
export function parseJstDate(text, now = new Date(), baseDate = null) {
  const s = String(text ?? '').normalize('NFKC').replace(/\([月火水木金土日]\)/g, ' ').trim();
  const m = /^(?:(?:(\d{4})\s*[/\-.年]\s*)?(\d{1,2})\s*[/\-.月]\s*(\d{1,2})\s*日?\s+|(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日)?(\d{1,2})(?::(\d{2})|時(?:(\d{1,2})分)?)$/.exec(s);
  if (!m) return null;

  const hour = Number(m[7]);
  const minute = Number(m[8] ?? m[9] ?? 0);
  const year = m[1] ?? m[4];
  const month = m[2] ?? m[5];
  const day = m[3] ?? m[6];

  if (!month) {
    if (!baseDate) return null;
    const b = new Date(baseDate.getTime() + JST);
    return jst(b.getUTCFullYear(), b.getUTCMonth() + 1, b.getUTCDate(), hour, minute);
  }
  if (year) return jst(Number(year), Number(month), Number(day), hour, minute);

  const thisYear = new Date(now.getTime() + JST).getUTCFullYear();
  const date = jst(thisYear, Number(month), Number(day), hour, minute);
  if (date && date > now) return date;
  const next = jst(thisYear + 1, Number(month), Number(day), hour, minute);
  return next && next - now < HALF_YEAR ? next : date;
}

// 無い日付（2/30 や 25:00）は null
function jst(year, month, day, hour, minute) {
  const d = new Date(Date.UTC(year, month - 1, day, hour, minute));
  const same = d.getUTCMonth() === month - 1 && d.getUTCDate() === day
    && d.getUTCHours() === hour && d.getUTCMinutes() === minute;
  return same ? new Date(d.getTime() - JST) : null;
}

// 入力欄に入れる形（parseJstDate で読み戻せる）。「2027/1/15 21:00」
export function jstText(iso) {
  const d = new Date(new Date(iso).getTime() + JST);
  return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()} `
    + `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

// Discordの日時表示。見る人の端末に合わせて「2027年1月15日金曜日 21:00」のように出る
export function discordTime(iso, style = 'F') {
  return `<t:${Math.floor(new Date(iso).getTime() / 1000)}:${style}>`;
}
