// 「大会の決まり」の画面。選ぶもの（本数・3位決定戦・切断）と、項目ごとの文章（ステージなど）。
// 大会を作るときと「ルールを変える」で、同じ画面を使う。
//
// 途中の内容はどこにも保存せず、押した人だけに見えるこの投稿に持たせておく
// （選んだものは選択欄に、文章は埋め込みに）。custom_id の大会IDは、作る前は new。

import { button, modal, row, select, PRIMARY, SUCCESS } from './discord.js';
import { embedTexts, textEmbeds, winsText, DISCONNECT, TEXTS } from './rules.js';

export const NEW = 'new';

const bestOf = (label, list) => list.map((n) => [String(n), `${label}: ${winsText(n)}`]);
const CHOICES = [
  { key: 'best_of', placeholder: '試合の本数を選ぶ（決勝のほか）', options: bestOf('試合', [1, 3, 5]), fixed: true },
  { key: 'final_best_of', placeholder: '決勝の本数を選ぶ', options: bestOf('決勝', [1, 3, 5, 7]), fixed: true },
  {
    key: 'third_place_match', placeholder: '3位決定戦をするか選ぶ', fixed: true,
    options: [['true', '3位決定戦: する'], ['false', '3位決定戦: しない']],
  },
  {
    key: 'disconnect', placeholder: '切断したときの決まりを選ぶ',
    options: Object.entries(DISCONNECT).map(([value, { label }]) => [value, `切断: ${label}`]),
  },
];

// 画面を組み立てる。locked は募集が終わったあと（対戦表に関わるものは変えられない）
export function sheet({ id, input = [], choices, texts, warning = '', locked = false }) {
  const isNew = id === NEW;
  const ready = CHOICES.every((c) => (locked && c.fixed) || choices[c.key]);
  return {
    content: `${warning ? `⚠️ ${warning}\n\n` : ''}**大会の決まり**\n`
      + `1. 下の4つを選びます${locked ? '（募集が終わったので、本数と3位決定戦は変えられません）' : ''}\n`
      + '2. 「文章で書く」で、ステージや賞品などを項目ごとに書きます（空欄の項目は載りません）\n'
      + `3. 「${isNew ? 'この内容で大会を作る' : 'この内容に変える'}」を押します${ready ? '' : '（4つとも選ぶと押せます）'}`,
    embeds: [...input, ...textEmbeds(texts, '文章で書いた決まり')],
    components: [
      ...CHOICES.map((c) => row({
        ...select(`choose:${id}:${c.key}`, c.placeholder, c.options.map(([value, label]) => ({
          value, label, ...(choices[c.key] === value ? { default: true } : {}),
        }))),
        ...(locked && c.fixed ? { disabled: true } : {}),
      })),
      row(
        button('文章で書く', `words:${id}`, PRIMARY),
        ...(isNew ? [button('大会名・日時を直す', 'retry')] : []),
        { ...button(isNew ? 'この内容で大会を作る' : 'この内容に変える', isNew ? 'make' : `saverules:${id}`, SUCCESS), disabled: !ready },
      ),
    ],
  };
}

// いまの画面から、途中の内容を読み戻す
export function readSheet(i) {
  const { embeds = [], components = [] } = i.message;
  const choices = {};
  const selects = components.flatMap((r) => r.components).filter((c) => c.custom_id?.startsWith('choose:'));
  for (const c of selects) {
    const chosen = c.options.find((o) => o.default);
    if (chosen) choices[c.custom_id.split(':')[2]] = chosen.value;
  }
  return {
    input: embeds.filter((e) => e.title === INPUT_TITLE),
    choices,
    texts: embedTexts(embeds),
    locked: selects.some((c) => c.disabled),
  };
}
export const INPUT_TITLE = '入力した内容';

export const wordsModal = (id, texts) => modal(`words:${id}`, '文章で書く決まり', TEXTS.map(({ key, ...field }) => ({
  ...field,
  id: key,
  style: 2, // 何行でも書ける欄
  required: false,
  value: texts[key],
  max_length: Math.max(field.max_length, texts[key]?.length ?? 0), // 前の形の大会の、長いルールも入るように
})));

// 選んだもののうち、大会の設定（DB）に入れるもの
export const settingsOf = (choices) => ({
  best_of: Number(choices.best_of),
  final_best_of: Number(choices.final_best_of),
  third_place_match: choices.third_place_match === 'true',
});
