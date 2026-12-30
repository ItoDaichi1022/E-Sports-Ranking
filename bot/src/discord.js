// Discordとのやりとり（署名の確認・APIの呼び出し・画面の部品）。

const API = 'https://discord.com/api/v10';

export class DiscordError extends Error {
  constructor(status, code, text) {
    super(`Discord ${status}: ${text.slice(0, 300)}`);
    this.status = status;
    this.code = code;
  }
}

export async function discord(env, method, path, body) {
  for (let attempt = 0; ; attempt += 1) {
    const res = await fetch(API + path, {
      method,
      headers: {
        Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
        'Content-Type': 'application/json',
        'User-Agent': 'DiscordBot (https://discord.com, 1.0)',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const text = await res.text();
    if (res.ok) return text ? JSON.parse(text) : null;

    let data = {};
    try { data = JSON.parse(text); } catch { /* JSONでない返事もある */ }
    // 混んでいるときは、言われた秒数だけ待って1度だけやり直す
    if (res.status === 429 && attempt === 0 && data.retry_after <= 6) {
      await new Promise((resolve) => { setTimeout(resolve, data.retry_after * 1000); });
      continue;
    }
    throw new DiscordError(res.status, data.code, text);
  }
}

// ---------------------------------------------------------------------------
// 署名の確認
//
// ボットのURLは誰でも叩ける。Discordが付けた署名を確かめて、本物の通知だけを通す。
// ここを通った通知の利用者IDだけが「操作した本人」として信用できる。
// ---------------------------------------------------------------------------

// 自分のアプリの情報（id はボットの利用者IDと同じ）と、確認に使う公開鍵。
// Workerが生きている間は使い回す
let app = null;
let publicKey = null;

export async function loadApp(env) {
  app ??= await discord(env, 'GET', '/applications/@me');
  return app;
}

async function loadPublicKey(env) {
  if (!publicKey) {
    const { verify_key: verifyKey } = await loadApp(env);
    publicKey = await crypto.subtle.importKey(
      'raw', hexToBytes(verifyKey), { name: 'Ed25519' }, false, ['verify'],
    );
  }
  return publicKey;
}

function hexToBytes(hex) {
  return Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));
}

export async function verifySignature(env, request, body) {
  const signature = request.headers.get('X-Signature-Ed25519') ?? '';
  const timestamp = request.headers.get('X-Signature-Timestamp') ?? '';
  // 形の違うものは、公開鍵を取りに行く前に断る
  if (!/^[0-9a-f]{128}$/i.test(signature) || !/^\d{1,12}$/.test(timestamp)) return false;
  return crypto.subtle.verify(
    { name: 'Ed25519' }, await loadPublicKey(env),
    hexToBytes(signature), new TextEncoder().encode(timestamp + body),
  );
}

// ---------------------------------------------------------------------------
// 返事
// ---------------------------------------------------------------------------

export const user = (interaction) => interaction.member.user; // 操作した人

export const EPHEMERAL = 64; // 押した本人にだけ見える
export const NO_MENTIONS = { parse: [] }; // 名前などに @everyone と書かれても通知を飛ばさない

export function message(payload) {
  const body = typeof payload === 'string' ? { content: payload } : payload;
  return { allowed_mentions: NO_MENTIONS, ...body };
}

export const reply = (payload) => ({ type: 4, data: { ...message(payload), flags: EPHEMERAL } });
export const replyPublic = (payload) => ({ type: 4, data: message(payload) });
// 押したボタンの付いていた投稿を書き換える
export const update = (payload) => ({ type: 7, data: message({ components: [], embeds: [], ...message(payload) }) });
// 3秒で終わらない処理の前に「考え中」を出す。続きは editReply で書く
export const thinking = () => ({ type: 5, data: { flags: EPHEMERAL } });
export const thinkingPublic = () => ({ type: 5 }); // 続きも全員に見える

export function editReply(env, interaction, payload) {
  return discord(env, 'PATCH',
    `/webhooks/${interaction.application_id}/${interaction.token}/messages/@original`, message(payload));
}

export function button(label, customId, style = 2) {
  return { type: 2, style, label, custom_id: customId };
}
export const linkButton = (label, url) => ({ type: 2, style: 5, label, url });
export const select = (customId, placeholder, options) => ({ type: 3, custom_id: customId, placeholder, options });
export const userSelect = (customId, placeholder) => ({ type: 5, custom_id: customId, placeholder });
export const row = (...components) => ({ type: 1, components });
export const PRIMARY = 1;
export const SUCCESS = 3;
export const DANGER = 4;

// 入力画面。options（[値, 表示] の並び）がある項目は選択欄、無い項目は文字の入力欄になる
export function modal(customId, title, fields) {
  return {
    type: 9,
    data: {
      custom_id: customId,
      title,
      components: fields.map(({ id, label, description, value, options, ...rest }) => ({
        type: 18,
        label,
        ...(description ? { description } : {}),
        component: options
          ? {
            ...select(id, '選んでください', options.map(([key, text]) => ({
              value: key, label: text, ...(key === value ? { default: true } : {}),
            }))),
            ...rest,
          }
          : { type: 4, custom_id: id, style: 1, ...(value ? { value } : {}), ...rest },
      })),
    },
  };
}

export function modalValues(interaction) {
  return Object.fromEntries(
    interaction.data.components.map(({ component }) => [component.custom_id, component.value ?? component.values?.[0] ?? '']),
  );
}

// 名前や大会名の中の記号を、太字やリンクとして解釈させない
export function escapeMarkdown(text) {
  return String(text).replace(/[\\*_~`|>#[\]()<:@-]/g, '\\$&');
}
