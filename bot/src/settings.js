// 大会の設定の入力欄（作成と編集で共通）。日時は when.js の画面で選ぶ。

import { reply, button, row, modal, PRIMARY } from './discord.js';
import { fromStamp } from './dates.js';
import { RULES_FIELD } from './rules.js';
import { datesPanel } from './when.js';

const FIELDS = [
  { id: 'name', label: '大会名', max_length: 80, placeholder: '例: 第1回 IgniteArena杯' },
  {
    id: 'capacity', label: '定員', description: '2〜64人。空欄なら64人', max_length: 3,
    placeholder: '64', required: false,
  },
  {
    id: 'stream', label: '配信のURL', description: '決まっていれば。ランキングに入るのはYouTubeで配信する大会だけです',
    max_length: 500, placeholder: 'https://www.youtube.com/…', required: false,
  },
];

// 配信のURLは、あとから運営メニューで足せる
const CREATE_FIELDS = [...FIELDS.filter((f) => f.id !== 'stream'), { ...RULES_FIELD, required: false }];

const cleanCapacity = (text) => text.normalize('NFKC').replace(/人$/, '').trim();

// ---------------------------------------------------------------------------
// 作成。入力欄 → 日時を選ぶ画面 → 作る
// ---------------------------------------------------------------------------

// dates は、日時を選んだあとで入力を直しに戻ったときの「開催日時:締切」
export function createModal(values = {}, dates = '') {
  return modal(`create:${dates && `:${dates}`}`, '大会を作る', CREATE_FIELDS.map((f) => ({ ...f, value: values[f.id] })));
}

export const createPanel = (state, input, problem) => datesPanel('', state, {
  done: 'この内容で大会を作る',
  extra: [button('入力を直す', `retry::${state.start}:${state.deadline}`)],
  embeds: inputEmbeds(input),
  problem,
});

// 入力を bot_create_tournament に渡す形にする
export const createSettings = (input, { start, deadline }) => ({
  name: input.name,
  capacity: cleanCapacity(input.capacity),
  date: fromStamp(start).toISOString(),
  entry_deadline: fromStamp(deadline).toISOString(),
});

// ---------------------------------------------------------------------------
// 編集
// ---------------------------------------------------------------------------

// 締め切ったあとに変えられるのは、大会名と配信のURLだけ（bot_update_tournament と同じ）
const editable = (t) => FIELDS.filter((f) => t.status === 'recruiting' || ['name', 'stream'].includes(f.id));

const currentInput = (t) => ({
  name: t.name,
  capacity: String(t.capacity ?? 64),
  stream: t.stream_url ?? '',
});

export function editModal(t, values = currentInput(t)) {
  return modal(`edit:${t.id}`, '大会を編集する', editable(t).map((f) => ({ ...f, value: values[f.id] })));
}

// 編集で変わった項目だけを bot_update_tournament に渡す形にする
export function readChanges(t, input) {
  const old = currentInput(t);
  const changed = (id) => input[id] !== undefined && input[id].trim() !== old[id];
  return {
    ...(changed('name') ? { name: input.name } : {}),
    ...(changed('capacity') ? { capacity: cleanCapacity(input.capacity) } : {}),
    ...(changed('stream') ? { stream_url: input.stream } : {}),
  };
}

// ---------------------------------------------------------------------------
// 入力した内容を投稿に残しておき、直すときに読み戻す
// ---------------------------------------------------------------------------

const inputEmbeds = (input) => [{
  title: '入力した内容',
  fields: FIELDS.filter((f) => f.id in input).map((f) => ({ name: f.label, value: input[f.id] || '（空）' })),
}, ...(input.rules?.trim() ? [{ title: RULES_FIELD.label, description: input.rules }] : [])];

// 間違いを伝える。打ち直しにならないよう「直す」ボタンを付ける
export const inputProblem = (text, input, retryId) => reply({
  content: `⚠️ ${text}`,
  embeds: inputEmbeds(input),
  components: [row(button('入力を直す', retryId, PRIMARY))],
});

export function previousInput(interaction) {
  const [settings, rules] = interaction.message.embeds;
  return {
    ...Object.fromEntries((settings?.fields ?? []).map((shown) => [
      FIELDS.find((f) => f.label === shown.name)?.id, shown.value === '（空）' ? '' : shown.value,
    ])),
    rules: rules?.description ?? '',
  };
}
