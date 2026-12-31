// 大会の内容を決める画面。種類ごとのボタンを押すと、その種類だけの入力画面が開く。
// 大会を作るときと「ルールを変える」で、同じ画面を使う。
//
// 途中の内容はどこにも保存せず、押した人だけに見えるこの投稿の埋め込みに持たせておく（項目名と、選んだ言葉・書いた文章）。
// custom_id の大会IDは、作る前は new。

import { button, modal, row, PRIMARY, SUCCESS } from './discord.js';
import { CHOICES, OTHER, TEXTS, winsText } from './rules.js';
import { FIELDS, readSettings, tightNote } from './settings.js';

export const NEW = 'new';

const choice = (id) => {
  const { options, ...item } = CHOICES.find((c) => c.id === id);
  return { required: false, ...item, options: Object.entries(options).map(([value, [label]]) => [value, label]) };
};
const text = (id) => {
  const { old, ...item } = TEXTS.find((x) => x.id === id);
  return { ...item, style: 2, required: false }; // 何行でも書ける欄
};
const bestOf = (list) => list.map((n) => [String(n), winsText(n)]);

// 種類ごとの画面。1つの入力画面に置けるのは5項目まで（Discordの決まり）
const PARTS = [
  { key: 'basic', label: '大会名・日程', items: FIELDS.map((f) => ({ required: true, ...f })) },
  {
    key: 'format', label: '試合の形式',
    items: [
      { id: 'best_of', label: '試合の本数（決勝以外）', options: bestOf([1, 3, 5]), required: true },
      { id: 'final_best_of', label: '決勝の本数', options: bestOf([1, 3, 5, 7]), required: true },
      { id: 'third_place_match', label: '3位決定戦', options: [['true', 'する'], ['false', 'しない']], required: true },
    ],
  },
  { key: 'stage', label: 'ステージ・キャラ', items: [choice('stage_first'), choice('stage_next'), text('stage'), choice('character'), text('change')] },
  { key: 'trouble', label: '禁止・違反', items: [text('ban'), choice('penalty')] },
  { key: 'other', label: '賞品・そのほか', items: [text('prize'), text('other')] },
];
const partsOf = (id) => PARTS.filter((p) => id === NEW || p.key !== 'basic'); // 作ったあとの日程は「大会を編集」で変える

const MISSING = '❗ まだ入れていません';

function partEmbed(part, number, values) {
  const fields = part.items.filter((x) => x.id !== OTHER.id && (values[x.id] || x.required)).map((x) => ({
    name: x.label,
    value: (x.options ? x.options.find(([key]) => key === values[x.id])?.[1] : values[x.id]) || MISSING,
    inline: Boolean(x.options) || part.key === 'basic',
  }));
  return { title: `${number}. ${part.label}`, ...(fields.length ? { fields } : { description: '空欄（なくてもかまいません）' }) };
}

// 作る（変える）前に直してもらうこと。無ければ空
function problemOf(id, values) {
  if (id === NEW && values.date) {
    const settings = readSettings(values);
    if (typeof settings === 'string') return settings;
  }
  if (values.stage_first === 'fixed' && !values.stage) {
    return '1本目を「決まったステージ」にしたときは、「ステージ・キャラ」の「ステージの補足」にステージの名前を書いてください。';
  }
  return '';
}

// 知らせるだけで、このまま作れること。無ければ空
function cautionOf(id, values) {
  if (id !== NEW || !values.date) return '';
  const { date, entry_deadline: deadline } = readSettings(values);
  return date ? tightNote(date, deadline) : '';
}

// 画面を組み立てる。locked は募集が終わったあと（対戦表に関わる「試合の形式」は変えられない）
export function sheet({ id, values, warning = '', locked = false }) {
  const isNew = id === NEW;
  const parts = partsOf(id);
  const missing = parts.filter((p) => p.items.some((x) => x.required && !values[x.id]));
  const problem = problemOf(id, values);
  const finish = isNew ? 'この内容で大会を作る' : 'この内容に変える';
  const alert = warning || problem || cautionOf(id, values);
  return {
    content: `${alert ? `⚠️ ${alert}\n\n` : ''}**${isNew ? '大会を作る' : 'ルールを変える'}**\n`
      + `下のボタンを押すと、その部分を入力できます。順番は自由で、何度でも直せます。${locked ? '\n募集が終わったので、「試合の形式」は変えられません。' : ''}\n`
      + (missing.length ? `**必ず入れるもの（あと${missing.length}つ）:** ${missing.map((p) => `「${p.label}」`).join('')}`
        : `${problem ? '直したら' : '必要なものはそろいました。よければ'}「${finish}」を押してください。`),
    embeds: [
      ...parts.map((p, n) => partEmbed(p, n + 1, values)),
      ...(values.other ? [{ title: OTHER.label, description: values.other }] : []),
    ],
    components: [
      row(...parts.map((p, n) => ({
        ...button(`${n + 1}. ${p.label}`, `part:${id}:${p.key}`, missing.includes(p) ? PRIMARY : undefined),
        ...(locked && p.key === 'format' ? { disabled: true } : {}),
      }))),
      row({ ...button(finish, isNew ? 'make' : `saverules:${id}`, SUCCESS), disabled: Boolean(missing.length || problem) }),
    ],
  };
}

// いまの画面から、途中の内容を読み戻す
export function readSheet(i) {
  const { embeds = [], components = [] } = i.message;
  const fields = embeds.flatMap((e) => e.fields ?? []);
  const values = {};
  for (const x of PARTS.flatMap((p) => p.items)) {
    const shown = fields.find((f) => f.name === x.label)?.value;
    if (shown && shown !== MISSING) values[x.id] = x.options ? x.options.find(([, label]) => label === shown)?.[0] : shown;
  }
  const other = embeds.find((e) => e.title === OTHER.label)?.description;
  if (other) values.other = other;
  return { values, locked: components.flatMap((r) => r.components).some((c) => c.disabled && c.custom_id?.endsWith(':format')) };
}

// 1つの種類の入力画面
export function partModal(id, key, values) {
  const part = PARTS.find((p) => p.key === key);
  const now = key === 'basic' && !values.date ? { deadline: '18:00', ...values } : values;
  return modal(`part:${id}:${key}`, part.label, part.items.map((x) => ({
    ...x,
    value: now[x.id],
    // 前の形の大会の、長いルールも入るように
    ...(x.max_length ? { max_length: Math.max(x.max_length, now[x.id]?.length ?? 0) } : {}),
  })));
}

// 選んだもののうち、大会の設定（DB）に入れるもの
export const settingsOf = (values) => ({
  best_of: Number(values.best_of),
  final_best_of: Number(values.final_best_of),
  third_place_match: values.third_place_match === 'true',
});
