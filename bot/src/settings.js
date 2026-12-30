// 大会の設定の入力欄（作成と編集で共通）。

import { reply, button, row, modal, PRIMARY } from './discord.js';
import { parseJstDate, jstText } from './dates.js';
import { RULES_FIELD } from './rules.js';

const FIELDS = [
  { id: 'name', label: '大会名', max_length: 80, placeholder: '例: 第1回 IgniteArena杯' },
  { id: 'date', label: '開催日時', description: '日本時間', max_length: 30, placeholder: '例: 1/15 21:00' },
  {
    id: 'deadline', label: 'エントリーの締切', description: '時刻だけなら、開催日と同じ日になります',
    max_length: 30, placeholder: '例: 18:00',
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

// Discordの入力欄は5つまで。作るときは、あとからでも足せる配信のURLの代わりにルールを聞く
const CREATE_FIELDS = [...FIELDS.filter((f) => f.id !== 'stream'), { ...RULES_FIELD, required: false }];

export function createModal(values = { deadline: '18:00' }) {
  return modal('create', '大会を作る', CREATE_FIELDS.map((f) => ({ ...f, value: values[f.id] })));
}

// 締め切ったあとに変えられるのは、大会名と配信のURLだけ（bot_update_tournament と同じ）
const editable = (t) => FIELDS.filter((f) => t.status === 'recruiting' || ['name', 'stream'].includes(f.id));

const currentInput = (t) => ({
  name: t.name,
  date: jstText(t.date),
  deadline: jstText(t.entry_deadline),
  capacity: String(t.capacity ?? 64),
  stream: t.stream_url ?? '',
});

export function editModal(t, values = currentInput(t)) {
  return modal(`edit:${t.id}`, '大会を編集する', editable(t).map((f) => ({ ...f, value: values[f.id] })));
}

const DATE_PROBLEM = '開催日時を読み取れませんでした。「1/15 21:00」のように入力してください。';
const DEADLINE_PROBLEM = '締切を読み取れませんでした。「18:00」や「1/15 18:00」のように入力してください。';
const cleanCapacity = (text) => text.normalize('NFKC').replace(/人$/, '').trim();

// 入力を bot_create_tournament に渡す形にする。読めない入力があれば、直し方の文を返す
export function readSettings(input, now = new Date()) {
  const date = parseJstDate(input.date, now);
  if (!date) return DATE_PROBLEM;
  const deadline = parseJstDate(input.deadline, now, date);
  if (!deadline) return DEADLINE_PROBLEM;
  return {
    name: input.name,
    date: date.toISOString(),
    entry_deadline: deadline.toISOString(),
    capacity: cleanCapacity(input.capacity),
  };
}

// 編集で変わった項目だけを bot_update_tournament に渡す形にする。
// 触っていない日時まで渡すと、過ぎた締切が「これからの日時に」と断られてしまう
export function readChanges(t, input, now = new Date()) {
  const old = currentInput(t);
  const changed = (id) => input[id] !== undefined && input[id].trim() !== old[id];
  const settings = {};
  let date = new Date(t.date);
  if (changed('name')) settings.name = input.name;
  if (changed('date')) {
    date = parseJstDate(input.date, now);
    if (!date) return DATE_PROBLEM;
    settings.date = date.toISOString();
  }
  if (changed('deadline')) {
    const deadline = parseJstDate(input.deadline, now, date);
    if (!deadline) return DEADLINE_PROBLEM;
    settings.entry_deadline = deadline.toISOString();
  }
  if (changed('capacity')) settings.capacity = cleanCapacity(input.capacity);
  if (changed('stream')) settings.stream_url = input.stream;
  return settings;
}

// 間違いを伝える。打ち直しにならないよう、入力した内容を添えて「直す」ボタンを付ける
export function inputProblem(text, input, retryId) {
  return reply({
    content: `⚠️ ${text}`,
    embeds: [{
      title: '入力した内容',
      fields: FIELDS.filter((f) => f.id in input).map((f) => ({ name: f.label, value: input[f.id] || '（空）' })),
    }, ...(input.rules?.trim() ? [{ title: RULES_FIELD.label, description: input.rules }] : [])],
    components: [row(button('入力を直す', retryId, PRIMARY))],
  });
}

// 上の投稿から、入力した内容を取り出す
export function previousInput(interaction) {
  const [settings, rules] = interaction.message.embeds;
  return {
    ...Object.fromEntries((settings?.fields ?? []).map((shown) => [
      FIELDS.find((f) => f.label === shown.name).id, shown.value === '（空）' ? '' : shown.value,
    ])),
    rules: rules?.description ?? '',
  };
}
