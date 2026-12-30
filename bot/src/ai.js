// CloudflareのAIを呼ぶところと、AIに渡す大会の設定。

import { jstText } from './dates.js';

const MODEL = '@cf/google/gemma-4-26b-a4b-it';

// 決まった形（schema）のJSONで答えてもらう
export async function runAI(env, { system, user, schema, timeout, maxTokens }) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('AIの返事が時間内に来なかった')), timeout);
  });
  const run = env.AI.run(MODEL, {
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'answer',
        strict: true,
        schema: {
          type: 'object', properties: schema, required: Object.keys(schema), additionalProperties: false,
        },
      },
    },
    chat_template_kwargs: { enable_thinking: false }, // 考える時間のぶん遅くなり、無料枠も減る
    max_completion_tokens: maxTokens,
    temperature: 0,
  });
  const res = await Promise.race([run, late]).finally(() => clearTimeout(timer));
  // JSONの前後に ```json などが付くことがある
  return JSON.parse(res.choices[0].message.content.match(/\{[\s\S]*\}/)[0]);
}

// 3位決定戦は初期値が「なし」で、作るときには聞いていない。募集中の「なし」は、運営がそう決めたのか、
// まだ触っていないだけなのか分からないので、決まったこととしては渡さない
const thirdPlaceText = (t) => {
  if (t.third_place_match) return '\n3位決定戦: あり';
  return t.status === 'recruiting' ? '' : '\n3位決定戦: なし';
};

export const settingsText = (t) => `大会名: ${t.name}
開催日時: ${jstText(t.date)}（日本時間）
エントリーの締切: ${jstText(t.entry_deadline)}（日本時間）
定員: ${t.capacity ?? 64}人
形式: 1対1のトーナメント。BO${t.best_of}（${(t.best_of + 1) / 2}本先取）、決勝はBO${t.final_best_of}（${(t.final_best_of + 1) / 2}本先取）${thirdPlaceText(t)}
配信のURL: ${t.stream_url ?? 'まだ決まっていない'}`;

// 抜き出した文が本当に元の文章にあるか。空白・記号・全角半角の違いは見ない
const plain = (text) => String(text ?? '').normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '');
export function isWritten(quote, source) {
  const q = plain(quote);
  return q.length >= 4 && plain(source).includes(q);
}
