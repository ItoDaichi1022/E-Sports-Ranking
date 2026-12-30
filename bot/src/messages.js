// 大会のチャンネルに出す投稿の文面。

import { button, linkButton, row, select, escapeMarkdown, PRIMARY, SUCCESS, DANGER } from './discord.js';
import { discordTime } from './dates.js';
import { findMatch, matchLabel, openMatches, roundLabel, winsNeeded } from './bracket.js';

const COLOR = 0xff6a2b;
const SELECT_LIMIT = 25; // Discordの決まり。1つの選択欄に入る数

export const siteUrl = (env, id) => `${env.SITE_URL}/tournaments/${id}/`;
const siteButton = (env, t, label = '対戦表を見る') => linkButton(label, siteUrl(env, t.id));

const entrant = (t, id) => t.entrants.find((e) => e.id === id);
export const nameOf = (t, id) => entrant(t, id)?.name ?? '不明な選手';
const boldName = (t, id) => `**${escapeMarkdown(nameOf(t, id))}**`;
// Discord IDの無い選手（サイトだけの古い登録）は名前で出す
const mention = (t, id) => (entrant(t, id)?.discordId ? `<@${entrant(t, id).discordId}>` : boldName(t, id));

// 通知を飛ばす相手。書いてあるだけでは飛ばず、ここに入れたIDにだけ届く
const notifyOnly = (discordIds) => ({ allowed_mentions: { users: [...new Set(discordIds.filter(Boolean))] } });
const discordIdsOf = (t, playerIds) => playerIds.map((id) => entrant(t, id)?.discordId);
const organizerMentions = (t) => t.organizers.map((id) => `<@${id}>`).join(' ');

// ---------------------------------------------------------------------------
// エントリーの投稿
// ---------------------------------------------------------------------------

export function entryMessage(env, t) {
  const open = t.status === 'recruiting' && new Date(t.entry_deadline) > new Date();
  return {
    embeds: [{
      title: escapeMarkdown(t.name),
      url: siteUrl(env, t.id),
      color: COLOR,
      fields: [
        { name: '開催日時', value: discordTime(t.date) },
        {
          name: 'エントリーの締切',
          value: open ? `${discordTime(t.entry_deadline)}（${discordTime(t.entry_deadline, 'R')}）` : '締め切りました',
        },
        { name: 'エントリー', value: `${t.entrants.length} / ${t.capacity ?? 64}人`, inline: true },
        { name: '形式', value: `1対1・BO${t.best_of}（決勝はBO${t.final_best_of}）`, inline: true },
        ...(t.stream_url ? [{ name: '配信', value: t.stream_url }] : []),
        ...(t.organizerDiscordId ? [{ name: '主催', value: `<@${t.organizerDiscordId}>` }] : []),
      ],
    }],
    components: [row(
      { ...button('エントリーする', `enter:${t.id}`, SUCCESS), disabled: !open },
      { ...button('取り消す', `cancel:${t.id}`), disabled: !open },
      button('名前を変える', 'rename'),
      siteButton(env, t, 'サイトで見る'),
      button('運営メニュー', `manage:${t.id}`),
    )],
  };
}

// ---------------------------------------------------------------------------
// 締切から開始まで
// ---------------------------------------------------------------------------

export const tooFewMessage = (env, t) => ({
  content: `${organizerMentions(t)} 締切になりましたが、参加者が${t.entrants.length}人のため対戦表を作れませんでした。\n`
    + '開催しない場合は、運営メニューから中止してください。',
  ...notifyOnly(t.organizers),
  components: [row(button('運営メニュー', `manage:${t.id}`))],
});

export const bracketMessage = (env, t) => ({
  content: `エントリーを締め切りました（${t.entrants.length}人）。**対戦表ができました！**\n`
    + `開始は ${discordTime(t.date)} です。`,
  components: [row(siteButton(env, t))],
});

export const prestartMessage = (env, t) => ({
  content: `${t.entrants.map((e) => mention(t, e.id)).join(' ')}\n`
    + `**まもなく開始です！**（${discordTime(t.date, 't')} 開始）\n対戦表で、最初の相手を確認してください。`,
  ...notifyOnly(t.entrants.map((e) => e.discordId)),
  components: [row(siteButton(env, t))],
});

// 配信台を選んで回戦を始める部品（案内の投稿と、運営メニューの両方で使う）
export function startRoundRows(t, index) {
  const options = openMatches(t.bracket, index).map((m) => ({
    label: `${m.isThirdPlace ? '3位決定戦: ' : ''}${nameOf(t, m.player1Id)} vs ${nameOf(t, m.player2Id)}`,
    value: m.id,
  }));
  const rows = [];
  for (let i = 0; i < options.length; i += SELECT_LIMIT) {
    rows.push(row(select(`pick:${t.id}:${index}:${i}`, '配信する試合を選んで始める', options.slice(i, i + SELECT_LIMIT))));
  }
  return [...rows, row(button('配信なしで始める', `pick:${t.id}:${index}:none`))];
}

export const readyMessage = (env, t, index) => ({
  content: `${organizerMentions(t)} **${roundLabel(t.bracket, index)}** を始められます。配信する試合を選んでください。`,
  ...notifyOnly(t.organizers),
  components: startRoundRows(t, index),
});

// ---------------------------------------------------------------------------
// 試合
// ---------------------------------------------------------------------------

const playerButtons = (env, t) => row(
  button('勝った（結果を報告）', `win:${t.id}`, SUCCESS),
  button('相手が来ない', `absent:${t.id}`),
  siteButton(env, t),
);

export function roundMessage(env, t, round) {
  const matches = openMatches(t.bracket, round.round_index);
  const streamed = (m) => round.streamed_match_ids.includes(m.id);
  const lines = matches.map((m) => `${streamed(m) ? '📺 ' : ''}${m.isThirdPlace ? '3位決定戦: ' : ''}`
    + `${mention(t, m.player1Id)} vs ${mention(t, m.player2Id)}`);
  const wins = winsNeeded(t, matches[0]);
  return {
    // Discordの決まりで2000文字まで。32試合でも収まる
    content: `**${roundLabel(t.bracket, round.round_index)}を開始します！**\n${lines.join('\n')}`.slice(0, 2000),
    ...notifyOnly(matches.flatMap((m) => discordIdsOf(t, [m.player1Id, m.player2Id]))),
    embeds: [{
      color: COLOR,
      description: [
        `**BO${wins * 2 - 1}（${wins}本先取）**です${matches.some((m) => m.isThirdPlace) ? `。3位決定戦はBO${t.best_of}` : ''}。`,
        '1. どちらかが部屋を作り、このチャンネルで相手に伝えます　例: `@相手 ルームID:1234`',
        ...(matches.some(streamed) ? ['　 📺 の試合の部屋は、運営が作ります'] : []),
        '2. 終わったら、**勝った人**が「勝った」を押します',
        '3. 10分待っても相手が来ないときは「相手が来ない」を押します',
      ].join('\n'),
    }],
    components: [playerButtons(env, t)],
  };
}

export const remindPlayersMessage = (env, t, matches) => ({
  content: '⏰ **開始から20分たちました。** 終わっていたら、勝った人が結果を報告してください。\n'
    + matches.map((m) => `${mention(t, m.player1Id)} vs ${mention(t, m.player2Id)}`).join('\n'),
  ...notifyOnly(matches.flatMap((m) => discordIdsOf(t, [m.player1Id, m.player2Id]))),
  components: [playerButtons(env, t)],
});

export const remindOrganizersMessage = (env, t, matches) => ({
  content: `${organizerMentions(t)} ⏰ 開始から30分たちましたが、まだ結果が出ていない試合があります。\n`
    + matches.map((m) => `${boldName(t, m.player1Id)} vs ${boldName(t, m.player2Id)}${
      t.walkovers.some((x) => x.match_id === m.id) ? '（不戦勝の申請に返事待ち）' : ''}`).join('\n'),
  ...notifyOnly(t.organizers),
  components: [row(button('運営メニュー', `manage:${t.id}`), siteButton(env, t))],
});

export function resultMessage(env, t, matchId) {
  const m = findMatch(t.bracket, matchId);
  // スコアは「player1側-player2側」で入っている。勝った側を先に書く
  const score = m.isWalkover ? '（不戦勝）'
    : ` ${(m.winnerId === m.player1Id ? m.score.split('-') : m.score.split('-').reverse()).join('-')} `;
  return {
    content: `✅ ${matchLabel(t.bracket, m)}: ${boldName(t, m.winnerId)}${score}${escapeMarkdown(nameOf(t, m.loserId))}`,
    components: [row(button('結果が違う', `dispute:${t.id}:${m.id}`))],
  };
}

export const disputeMessage = (t, match, playerId) => ({
  content: `${organizerMentions(t)} ${mention(t, playerId)} から「結果が違う」と連絡がありました。\n`
    + `${matchLabel(t.bracket, match)}: ${boldName(t, match.player1Id)} vs ${boldName(t, match.player2Id)}\n`
    + '2人とも、正しい結果をここに書いてください。',
  ...notifyOnly([...t.organizers, ...discordIdsOf(t, [match.player1Id, match.player2Id])]),
});

export const walkoverRow = (t, requestId, name) => row(
  button(`${name} の不戦勝を認める`, `woyes:${t.id}:${requestId}`, SUCCESS),
  button('認めない', `wono:${t.id}:${requestId}`, DANGER),
);

export const walkoverMessage = (t, requestId, me, opponent) => ({
  content: `${organizerMentions(t)} ${mention(t, me.id)} が不戦勝を申請しました。\n`
    + `${mention(t, opponent.id)} さん、いる場合はすぐにここへ書き込んでください。`,
  ...notifyOnly([...t.organizers, opponent.discordId]),
  components: [walkoverRow(t, requestId, me.name)],
});

export const walkoverDeniedMessage = (t, requesterId) => ({
  content: `${mention(t, requesterId)} 不戦勝は認められませんでした。試合を行ってください。`,
  ...notifyOnly(discordIdsOf(t, [requesterId])),
});

// ---------------------------------------------------------------------------
// 終わり
// ---------------------------------------------------------------------------

export const finishRow = (t) => row(button('結果を確定する', `finish:${t.id}`, PRIMARY));

export const decidedMessage = (env, t) => ({
  content: `${organizerMentions(t)} **全試合が終わりました！** 対戦表を確認して、よければ結果を確定してください。`,
  ...notifyOnly(t.organizers),
  components: [row(...finishRow(t).components, siteButton(env, t))],
});

export function finishedMessage(env, t) {
  const at = (depth) => t.entrants.filter((e) => e.placement === depth).map((e) => mention(t, e.id)).join(' ');
  const third = at(3);
  const lines = [
    ['🥇 優勝', at(1)], ['🥈 準優勝', at(2)], ['🥉 3位', third], [third ? '4位' : '🥉 ベスト4', at(4)],
  ].filter(([, who]) => who).map(([label, who]) => `${label}: ${who}`);
  return {
    content: `**${escapeMarkdown(t.name)} 結果発表**\n${lines.join('\n')}\n\nみなさん、おつかれさまでした！`,
    ...notifyOnly(t.entrants.filter((e) => e.placement === 1).map((e) => e.discordId)),
    components: [row(siteButton(env, t, 'サイトで結果を見る'))],
  };
}
