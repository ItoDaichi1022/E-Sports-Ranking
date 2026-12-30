// Discordボットの入口（Cloudflare Workers）。
//
//   POST /       Discordからの通知（ボタンが押された、など）
//   GET  /setup  準備。コマンドの登録と、通知の送り先の設定をする（何度開いても同じ）
//   1分ごと      締切・開始の案内・催促など、時刻で動くもの（wrangler.jsonc の triggers）

import { discord, verifySignature } from './discord.js';
import { checkConnection } from './db.js';
import { handle, COMMANDS } from './handlers.js';
import { tick } from './progress.js';

// チャンネルを見る・管理、メッセージの送信、埋め込みリンク、メッセージ履歴を読む
const PERMISSIONS = (1 << 10) | (1 << 4) | (1 << 11) | (1 << 14) | (1 << 16);

export default {
  async fetch(request, env, ctx) {
    const { pathname, origin } = new URL(request.url);

    if (request.method === 'POST' && pathname === '/') {
      const body = await request.text();
      if (!await verifySignature(env, request, body)) return new Response('bad signature', { status: 401 });
      const interaction = JSON.parse(body);
      if (interaction.type === 1) return Response.json({ type: 1 }); // つながるかの確認
      return Response.json(await handle(env, interaction, (p) => ctx.waitUntil(p)));
    }
    if (request.method === 'GET' && pathname === '/setup') return setup(env, origin);
    return new Response('Not found', { status: 404 });
  },

  scheduled: (controller, env) => tick(env),
};

async function setup(env, origin) {
  const missing = ['DISCORD_BOT_TOKEN', 'SUPABASE_SECRET_KEY'].filter((k) => !env[k]);
  if (missing.length) return page(`まだ登録されていない鍵があります: ${missing.join(' と ')}`, 500);

  try {
    const app = await discord(env, 'GET', '/applications/@me');
    try {
      await checkConnection(env);
    } catch (err) {
      console.error(err);
      return page('Supabaseにつながりません。SUPABASE_SECRET_KEY を確かめてください（公開用の鍵では動きません）。', 500);
    }

    await discord(env, 'PUT', `/applications/${app.id}/commands`, COMMANDS);
    if (app.interactions_endpoint_url !== `${origin}/`) {
      await discord(env, 'PATCH', '/applications/@me', { interactions_endpoint_url: `${origin}/` });
    }
    const invite = `https://discord.com/oauth2/authorize?client_id=${app.id}`
      + `&scope=bot+applications.commands&permissions=${PERMISSIONS}`;
    return page(`準備ができました。${app.bot_public
      ? '<p>⚠️ このボットは、いま誰でも自分のサーバーに入れられます。Discordの開発者ページで Public Bot をオフにしてください。</p>'
      : ''}<p><a href="${invite}">ボットをサーバーに入れる</a></p>`);
  } catch (err) {
    console.error(err);
    return page(err.status === 401
      ? 'Discordのトークンが違うようです。DISCORD_BOT_TOKEN を確かめてください。'
      : 'うまくいきませんでした。1分ほど待ってから、もう一度開いてください。', 500);
  }
}

function page(html, status = 200) {
  return new Response(`<!doctype html><html lang="ja"><meta charset="utf-8">
<meta name="viewport" content="width=device-width"><meta name="robots" content="noindex">
<title>ボットの準備</title><body style="font:18px/1.8 sans-serif;max-width:36em;margin:3em auto;padding:0 1em">${html}</body></html>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
