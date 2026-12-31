// 大会のチャンネルに出す投稿の文面。引数の at は、役割ごとの投稿先のID（channels.js）。

import { button, linkButton, row, select, escapeMarkdown, PRIMARY, SUCCESS, DANGER } from './discord.js';
import { discordTime } from './dates.js';
import {
  chosenStream, disputesOf, isSolo, isWaiting, matchLabel, openMatches, roomIdOf, roundLabel, threadOf, waitingMatches, winsNeeded,
} from './bracket.js';

const COLOR = 0xff6a2b;
const SELECT_LIMIT = 25; // Discordの決まり。1つの選択欄に入る数

export const siteUrl = (env, id) => `${env.SITE_URL}/tournaments/${id}/`;
const siteButton = (env, t, label) => linkButton(label, siteUrl(env, t.id)); // 大会の詳細
const bracketButton = (env, t) => linkButton('対戦表を見る', `${siteUrl(env, t.id)}bracket/`);

const entrant = (t, id) => t.entrants.find((e) => e.id === id);
export const nameOf = (t, id) => entrant(t, id)?.name ?? '不明な選手';
const boldName = (t, id) => `**${escapeMarkdown(nameOf(t, id))}**`;
// Discord IDの無い選手（サイトだけの古い登録）は名前で出す
const mention = (t, id) => (entrant(t, id)?.discordId ? `<@${entrant(t, id).discordId}>` : boldName(t, id));

// 通知を飛ばす相手。書いてあるだけでは飛ばず、ここに入れたIDにだけ届く
const notifyOnly = (discordIds) => ({ allowed_mentions: { users: [...new Set(discordIds.filter(Boolean))] } });
const discordIdsOf = (t, playerIds) => playerIds.map((id) => entrant(t, id)?.discordId);
// 参加者全員への呼びかけ。ロールの無い大会（以前の形）では1人ずつ
const everyone = (t, at) => (at.memberRole
  ? { text: `<@&${at.memberRole}>`, notify: { allowed_mentions: { roles: [at.memberRole] } } }
  : { text: t.entrants.map((e) => mention(t, e.id)).join(' '), notify: notifyOnly(t.entrants.map((e) => e.discordId)) });
const organizerIds = (t) => t.organizers.map((o) => o.discordId).filter(Boolean);
const organizerMentions = (t) => organizerIds(t).map((id) => `<@${id}>`).join(' ');

// ---------------------------------------------------------------------------
// エントリーの投稿。だれでも見られるので、運営と参加者のためのボタンは置かない
// ---------------------------------------------------------------------------

export function entryMessage(env, t, at) {
  const open = isOpen(t);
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
        // 「ルール＆配信URL」のチャンネルが無い大会（以前の形）では、URLをここに載せる
        ...(at.rules !== at.entry ? [{ name: 'ルール・配信', value: `<#${at.rules}>` }]
          : t.stream_url ? [{ name: '配信', value: t.stream_url }] : []),
        ...(t.organizerDiscordId ? [{ name: '主催', value: `<@${t.organizerDiscordId}>` }] : []),
      ],
    }],
    components: [row(
      { ...button('エントリーする', `enter:${t.id}`, SUCCESS), disabled: !open },
      button('名前を変える', 'rename'),
      siteButton(env, t, 'サイトで見る'),
      // 運営だけのチャンネルが無い大会（以前の形）では、ほかに置く場所が無い
      ...(at.staff === at.entry ? [button('運営メニュー', `manage:${t.id}`)] : []),
    )],
  };
}

// ---------------------------------------------------------------------------
// 募集と結果の投稿（lobby.js）。読むのはほとんど選手なので、大会を作るボタンは置かない
// ---------------------------------------------------------------------------

export const isOpen = (t) => t.status === 'recruiting' && new Date(t.entry_deadline) > new Date();

// at は、受付中だけ要る
export function lobbyMessage(env, t, at) {
  const open = isOpen(t);
  return {
    embeds: [{
      title: `🏆 ${escapeMarkdown(t.name)}`,
      url: siteUrl(env, t.id),
      color: COLOR,
      description: open
        ? `**参加者を募集しています！**\n<#${at.rules}> を読んでから、下の「エントリーする」を押してください。`
        : 'エントリーの受付は終了しました。',
      fields: [
        { name: '開催日時', value: discordTime(t.date) },
        ...(open ? [
          { name: 'エントリーの締切', value: `${discordTime(t.entry_deadline)}（${discordTime(t.entry_deadline, 'R')}）` },
          { name: '定員', value: `${t.capacity ?? 64}人` },
        ] : []),
      ],
    }],
    components: [row(
      ...(open ? [button('エントリーする', `enter:${t.id}`, SUCCESS)] : []), siteButton(env, t, 'サイトで見る'),
    )],
  };
}

// ずっと残るので、サーバーを抜けた人も読めるように、メンションではなく名前で書く
export const lobbyResultMessage = (env, t) => ({
  embeds: [{
    title: `🏆 ${escapeMarkdown(t.name)} 結果`,
    url: siteUrl(env, t.id),
    color: COLOR,
    description: podium(t, (id) => boldName(t, id)).slice(0, 3).join('\n'),
  }],
  components: [row(bracketButton(env, t))],
});

export const lobbyGoneMessage = (_env, t) => ({
  embeds: [{
    title: escapeMarkdown(t.name),
    color: COLOR,
    description: t.status === 'finished' ? 'この大会の記録は消されました。' : 'この大会は中止になりました。',
  }],
  components: [],
});

// 「/パネル」で置く、入口の投稿。「大会掲示板」と「大会を開く」の代わりを1つでする
export const panelMessage = (env) => ({
  embeds: [{
    title: 'IgniteArena',
    color: COLOR,
    description: [
      'フラッシュパーティーの大会に出たり、開いたりできます。',
      '',
      '**大会に出る**',
      '1. 大会ができると、このチャンネルに募集のお知らせが出ます',
      '2. お知らせの「エントリーする」を押します',
      '3. 対戦相手や進め方は、ボットが案内します',
      '',
      '**大会を開く**',
      '下の「大会を作る」から、だれでも開けます。専用のチャンネルは自動でできます。',
      '参加者の質問には、AIがルールを読んで答えます。',
      '-# 1対1のトーナメント／最大64人／同時に開けるのは1人1つまで',
      '',
      '対戦表・成績・ランキングは、サイトに残ります。',
    ].join('\n'),
  }],
  components: [row(
    button('大会を作る', 'create', PRIMARY), button('名前を変える', 'rename'),
    linkButton('使い方', `${env.SITE_URL}/guide/`), linkButton('サイトを見る', `${env.SITE_URL}/`),
  )],
});

// ---------------------------------------------------------------------------
// サーバーの入口（server.js）
// ---------------------------------------------------------------------------

// 大会の出方。来る人のほとんどは選手なので、出る人のことだけを書く（開く人には serverHostMessage）。
// 確認の質問（server.js の QUESTIONS）の答えは、ここに書いておくこと
const playerGuide = (board) => ({
  title: '大会の出方',
  color: COLOR,
  description: [
    `1. 大会ができると、${board ? '「大会掲示板」に' : ''}募集のお知らせが出ます`,
    '2. お知らせの**「エントリーする」**を押します。はじめての人は、選手名とふりがなを決めます',
    '3. 開始の30分前と、試合が始まるときに、通知が届きます',
    '4. 試合は、対戦する2人だけの部屋で進めます。終わったら、勝者が結果を入力します',
    '',
    '**困ったとき**',
    '・わからないことは、大会の**「質問・意見」**に書くと、AIが答えます。答えられないことは運営に伝わります',
    '・試合中は、試合の部屋の「運営を呼ぶ」を押してください',
  ].join('\n'),
});
const guideRow = (env) => row(
  linkButton('くわしい使い方', `${env.SITE_URL}/guide/`), linkButton('サイトを見る', `${env.SITE_URL}/`),
);

// サーバーのルールは、必ず1つめの埋め込みに置く（打ち直すときに、ここから読み戻す）。
// gate: 読むまで、ほかのチャンネルを隠しているか
export const serverRulesMessage = (env, text, introId, { gate, board }) => {
  const guide = playerGuide(board);
  if (gate) guide.description += `\n\n✅ **読み終わったら、<#${introId}> に戻って「読みました」を押してください。**`;
  return { embeds: [{ title: 'サーバーのルール', color: COLOR, description: text }, guide], components: [guideRow(env)] };
};

// 最初に見るところ。することの順番だけを書き、説明は「ルール」に任せる。
// guide: 「ルール」が人の作ったチャンネルで、ボットが大会の出方を書けないとき、ここに載せる
export const serverIntroMessage = (env, rulesId, { gate, board, guide }) => ({
  embeds: [{
    title: 'はじめに',
    color: COLOR,
    description: [
      'ようこそ！ フラッシュパーティーの大会に出られるサーバーです。',
      '',
      ...(gate ? [
        `**1.** 📖 <#${rulesId}> を読む`,
        '**2.** ここに戻って、下の**「読みました」**を押す',
        '**3.** 3つの質問に答える',
        '',
        '🔒 答え終わると、ほかのチャンネルが見えるようになります。',
      ] : [`📖 まず、<#${rulesId}> を読んでください。`]),
    ].join('\n'),
  }, ...(guide ? [playerGuide(board)] : [])],
  components: [
    ...(gate ? [row(button('読みました', 'read', SUCCESS))] : []),
    ...(guide ? [guideRow(env)] : []),
  ],
});

export const BOARD_TITLE = '大会掲示板';
export const serverBoardMessage = (env, hostId) => ({
  embeds: [{
    title: BOARD_TITLE,
    color: COLOR,
    description: '大会の募集と結果が、ここに出ます。\n出たい大会のお知らせから進んで、「エントリーする」を押してください。\n\n'
      + `-# 大会を開いてみたい人は <#${hostId}> へ`,
  }],
  components: [row(button('名前を変える', 'rename'), linkButton('サイトを見る', `${env.SITE_URL}/`))],
});

export const serverHostMessage = (env, boardId) => ({
  embeds: [{
    title: '大会を開く',
    color: COLOR,
    description: [
      '大会は、だれでも開けます。開いた人が、その大会の運営になります。',
      '',
      '**はじめ方**',
      '1. 下の「大会を作る」を押して、日程・試合の形式・ルールを決めます',
      `2. 専用のチャンネルが自動ででき、<#${boardId}> に募集のお知らせが出ます`,
      '',
      '**運営がすること**',
      '1. 運営だけに見える「運営連絡」を開きます。案内は全部ここに届きます',
      '2. 締切になると、対戦表が自動でできます。回戦ごとに、配信する試合を選んで始めます（配信なしでも始められます）',
      '3. 「結果が違う」「運営を呼ぶ」、不戦勝の申請、AIが答えられなかった質問に対応します',
      '4. 全試合が終わったら「結果を確定する」を押します。結果発表が出て、サイトに残ります',
      '',
      '日時やルールの変更、運営を増やす、参加者を外す、中止は、「運営連絡」の「運営メニュー」からできます。',
      '',
      '-# 1対1のトーナメント／最大64人／同時に開けるのは1人1つまで',
    ].join('\n'),
  }],
  components: [row(button('大会を作る', 'create', PRIMARY), linkButton('サイトを見る', `${env.SITE_URL}/`))],
});

// エントリーした人にだけ見せる（本人への返事と、「選手連絡」）
export const cancelRow = (t) => row(button('エントリーを取り消す', `cancel:${t.id}`));

// ---------------------------------------------------------------------------
// 締切から開始まで
// ---------------------------------------------------------------------------

export const tooFewMessage = (env, t) => ({
  content: `${organizerMentions(t)} 締切になりましたが、参加者が${t.entrants.length}人のため対戦表を作れませんでした。\n`
    + '開催しない場合は、運営メニューから中止してください。',
  ...notifyOnly(organizerIds(t)),
  components: [row(button('運営メニュー', `manage:${t.id}`))],
});

export const bracketMessage = (env, t, at) => ({
  content: `${everyone(t, at).text}\nエントリーを締め切りました（${t.entrants.length}人）。**対戦表ができました！**\n`
    + `開始は ${discordTime(t.date)} です。`,
  ...everyone(t, at).notify,
  components: [row(bracketButton(env, t))],
});

export const rescheduledMessage = (t, at) => ({
  content: `${everyone(t, at).text}\n**日時が変わりました。**\n`
    + `開催: ${discordTime(t.date)}\nエントリーの締切: ${discordTime(t.entry_deadline)}`,
  ...everyone(t, at).notify,
});

// 組み合わせの入れ替え。相手が変わった人（入れ替えた2人と、その相手）に知らせる
export function swappedMessage(env, t, playerIds) {
  const matches = t.bracket.rounds[0].matches.filter((m) => playerIds.some((id) => [m.player1Id, m.player2Id].includes(id)));
  const ids = matches.flatMap((m) => [m.player1Id, m.player2Id]).filter(Boolean);
  const stream = chosenStream(t, 0);
  return {
    content: `**組み合わせが変わりました。**\n${matches.map((m) => (m.player1Id && m.player2Id
      ? `${m === stream ? '📺 配信台: ' : ''}${mention(t, m.player1Id)} vs ${mention(t, m.player2Id)}${
        m === stream && roomIdOf(t, m) ? `　${roomText(roomIdOf(t, m))}` : ''}`
      : `${mention(t, m.player1Id ?? m.player2Id)} は次の回戦から`)).join('\n')}`,
    ...notifyOnly(discordIdsOf(t, ids)),
    components: [row(bracketButton(env, t))],
  };
}

// エントリーのチャンネルのいちばん上に置く。参加していない人には見えないチャンネルは、リンクにしない
export const howToMessage = (at) => ({
  embeds: [{
    title: '大会の進め方',
    color: COLOR,
    description: [
      `1. <#${at.rules}> を読んでから、下の「エントリーする」を押します。締切までは、「選手連絡」のボタンで取り消せます`,
      '2. 締切になると対戦表ができ、「お知らせ」に出ます',
      '3. 開始の30分前と、試合が始まるときに、「選手連絡」でお知らせします',
      '4. 試合が始まると、「試合・結果」の中に**対戦する2人だけの部屋**ができます。どちらかがゲームで部屋を作り、**ルームIDを入力**します',
      '5. 終わったら、**勝者**が同じ部屋で結果を入力します',
      '6. その回戦の全試合が終わると、次の回戦に進みます',
      '',
      `❓ **わからないことは、<#${at.question}> にそのまま書いてください。** AIがルールを読んで答えます。エントリーの前でも聞けます`,
      '🆘 試合中に困ったら、試合の部屋の「運営を呼ぶ」を押してください',
    ].join('\n'),
  }],
});

const STREAM_TITLE = '📺 **配信のURL**';
export const streamUrlMessage = (t) => ({ content: `${STREAM_TITLE}\n${t.stream_url || 'まだ決まっていません。決まったら、ここに出ます。'}` });
export const isStreamUrlMessage = (post) => post.content.startsWith(STREAM_TITLE);

// チャンネルを作ったときに、使い方として置いておく投稿
export const introMessages = (env, t, at) => ({
  news: {
    content: '大会のお知らせを出すチャンネルです。対戦表・日時やルールの変更・配信のURL・結果発表は、ここに出ます。',
    components: [row(siteButton(env, t, 'サイトで見る'))],
  },
  result: '試合の結果が出るチャンネルです。\n試合が始まると、この中に**対戦する2人だけの部屋（スレッド）**ができて、通知が届きます。'
    + 'ルームIDの共有と結果の報告は、そこでします。',
  notice: {
    content: `参加者への連絡です。試合の開始と配信台を、ここでお知らせします。**通知が届くようにしておいてください。**\n`
      + `ルール: <#${at.rules}>　わからないこと: <#${at.question}> に書くと、AIが答えます\n`
      + '出られなくなったら、締切までに下のボタンで取り消してください。',
    components: [cancelRow(t)],
  },
  question: {
    embeds: [{
      title: '質問は、ここにそのまま書いてください',
      color: COLOR,
      description: [
        '**1〜2分で、AIが返信します。** コマンドやボタンは要りません。',
        '',
        '**たとえば**',
        '> キャラは途中で変えられますか？',
        '> エントリーは何時までですか？',
        '',
        '・AIが答えられないことは、運営に伝わります。運営がここで答えるので、待っていてください',
        '・AIの返事に続けて聞くときは、その返事に「返信」してください',
        '・意見や感想も、自由に書いてください',
        `・ルールの全文は <#${at.rules}> にあります`,
        '・試合中に急ぐときは、試合の部屋の「運営を呼ぶ」を押してください',
      ].join('\n'),
    }],
  },
  chat: '自由に話してください。対戦相手探しや、大会の感想もどうぞ。\n'
    + `ここの書き込みに、AIは答えません。質問は <#${at.question}> に書いてください。`,
  staff: {
    content: '**運営だけに見える**チャンネルです。運営への連絡は、すべてここに届きます。\n'
      + '大会の操作は、下の「運営メニュー」から。このボタンは参加者には見えません。\n'
      + '（届くもの: 配信台を選ぶ案内、不戦勝の申請、「結果が違う」「運営を呼ぶ」、AIが答えられなかった質問、終わっていない試合）',
    embeds: [{
      title: '参加者の質問には、AIが答えます',
      color: COLOR,
      description: [
        `参加者が <#${at.question}> に書いた質問に、AIが**大会のルール**を読んで返信します。運営がすることは2つだけです。`,
        '',
        '1. **ルールをくわしく書いておく。** 書いてあることだけを答えるので、くわしいほど答えられます。書いたあとにAIが点検し、迷いそうなところをここで知らせます',
        `2. **AIが答えられなかった質問に答える。** ここに届くので、<#${at.question}> で返信してください`,
        '',
        '運営が書いたものには、AIは返信しません（試すときは、運営でない人に書いてもらってください）。',
      ].join('\n'),
    }],
    components: [row(button('運営メニュー', `manage:${t.id}`), button('ルールを変える', `rules:${t.id}`))],
  },
});

export const prestartMessage = (env, t, at) => ({
  content: `${everyone(t, at).text}\n`
    + `**まもなく開始です！**（${discordTime(t.date, 't')} 開始）\n対戦表で、最初の相手を確認してください。\n`
    + `わからないことは、今のうちに <#${at.question}> に書いてください。AIが答えます。`,
  ...everyone(t, at).notify,
  components: [row(bracketButton(env, t))],
});

// 選択欄。25個を超えるぶんは次の欄に分ける
export function selectRows(customId, placeholder, options) {
  const rows = [];
  for (let i = 0; i < options.length; i += SELECT_LIMIT) {
    const part = options.length > SELECT_LIMIT ? `（${i + 1}〜${Math.min(i + SELECT_LIMIT, options.length)}）` : '';
    rows.push(row(select(`${customId}:${i}`, placeholder + part, options.slice(i, i + SELECT_LIMIT))));
  }
  return rows;
}

const matchOptions = (t, matches) => matches.map((m) => ({
  label: `${m.isThirdPlace ? '3位決定戦: ' : ''}${nameOf(t, m.player1Id)} vs ${nameOf(t, m.player2Id)}`,
  value: m.id,
}));

// 1試合ずつ配信する回戦で、次の試合を選ぶ部品
export const nextMatchRows = (t) => selectRows(`next:${t.id}`, '次に配信する試合を選ぶ', matchOptions(t, waitingMatches(t)));

// 配信台を選んで回戦を始める部品（案内の投稿と、運営メニューの両方で使う）
export function startRoundRows(t, index) {
  const options = matchOptions(t, openMatches(t.bracket, index));
  const chosen = chosenStream(t, index);
  return [
    ...selectRows(`pick:${t.id}:${index}`, chosen ? '配信台・ルームIDを変える' : '配信する試合を選ぶ', options),
    row(...(chosen ? [
      button('決めた配信台で始める', `pick:${t.id}:${index}:${chosen.id}`, PRIMARY),
      button('配信台をなしに戻す', `unstream:${t.id}:${index}`),
    ] : [button('配信なしで始める', `pick:${t.id}:${index}:none`)])),
  ];
}

const pairText = (t, m) => `${boldName(t, m.player1Id)} vs ${boldName(t, m.player2Id)}`;
export const chosenText = (t, index) => {
  const m = chosenStream(t, index);
  return m ? `配信台は ${pairText(t, m)} に決まっています（${roomIdOf(t, m) ? roomText(roomIdOf(t, m)) : 'ルームIDはまだ'}）。` : '配信する試合を選んでください。';
};

// early は開始時刻より前（1回戦の組み合わせが決まった直後）
export const readyMessage = (env, t, index, early) => ({
  content: `${organizerMentions(t)} **${roundLabel(t.bracket, index)}** ${early
    ? `の組み合わせが決まりました。**今のうちに配信台を決めておけます。** 選んでルームIDを入れると、「選手連絡」に出ます。\n開始は ${discordTime(t.date)} です。時間になったら、ここでもう一度お知らせします。`
    : `を始められます。${chosenText(t, index)}`}${disputeNote(t)}`,
  ...notifyOnly(organizerIds(t)),
  components: [...startRoundRows(t, index), ...(disputeNote(t) ? [row(button('運営メニュー', `manage:${t.id}`))] : [])],
});

// 運営への案内を、もう一度出すとき
export const nudgeMessage = (payload) => ({
  ...payload, content: `⏰ **まだ済んでいないようなので、もう一度お知らせします。**\n${payload.content}`,
});

const roomText = (room) => `ルームID：${escapeMarkdown(room)}`;

// 配信台のお知らせ。old は、配信台ではなくなった試合
export const streamMessage = (t, match, room, old) => ({
  content: [
    ...(match ? [`${mention(t, match.player1Id)} ＆ ${mention(t, match.player2Id)}　配信台です`,
      room ? roomText(room) : 'ルームID：決まりしだい、ここでお知らせします'] : []),
    ...(old ? [`${mention(t, old.player1Id)} ＆ ${mention(t, old.player2Id)}　配信台ではなくなりました`] : []),
  ].join('\n'),
  ...notifyOnly([match, old].filter(Boolean).flatMap((m) => discordIdsOf(t, [m.player1Id, m.player2Id]))),
});

// 1試合ずつ配信する回戦。運営に次の試合を選んでもらう
export const nextMessage = (env, t, index) => ({
  content: `${organizerMentions(t)} **${roundLabel(t.bracket, index)}** の、次に配信する試合を選んでください（残り${waitingMatches(t).length}試合）。\n`
    + 'ルームIDを入れると、その試合が始まります。',
  ...notifyOnly(organizerIds(t)),
  components: nextMatchRows(t),
});

// 順番が来た2人へ
export const liveMessage = (t, m, room) => ({
  content: `${mention(t, m.player1Id)} ＆ ${mention(t, m.player2Id)}　配信台です。**順番が来ました！**\n${
    room ? roomText(room) : 'ルームID：試合の部屋で、どちらかが入力してください'}`,
  ...notifyOnly(discordIdsOf(t, [m.player1Id, m.player2Id])),
});

// ---------------------------------------------------------------------------
// 試合
// ---------------------------------------------------------------------------

// 試合の部屋（rooms.js）に出す投稿。ルームIDが入って初めて、報告のボタンが出る
const enterRoom = (t, m, label, style) => button(label, `room:${t.id}:${m.id}`, style);
const callStaff = (t, m) => button('運営を呼ぶ', `call:${t.id}:${m.id}`);
const absent = (t, m) => button('相手が来ない', `absent:${t.id}:${m.id}`);
const pair = (t, m) => ({
  text: `${mention(t, m.player1Id)} vs ${mention(t, m.player2Id)}`,
  notify: notifyOnly(discordIdsOf(t, [m.player1Id, m.player2Id])),
});

const roomButtons = (t, m, room) => row(...(room ? [
  button('結果を入力（勝者が報告）', `win:${t.id}:${m.id}`, SUCCESS), absent(t, m), enterRoom(t, m, 'ルームIDを変える'),
] : [enterRoom(t, m, 'ルームIDを入力', PRIMARY), absent(t, m)]), callStaff(t, m));

export const roomIdMessage = (t, m, room) => ({
  content: `${pair(t, m).text}\n**${roomText(room)}**\n試合が終わったら、**勝者**が結果を入力してください。`,
  ...pair(t, m).notify,
  components: [roomButtons(t, m, room)],
});

export const matchRoomMessage = (t, m, room) => (room ? roomIdMessage(t, m, room) : {
  content: `${pair(t, m).text}\nどちらかがゲームで部屋を作り、**ルームIDを入力**してください。入力すると相手に伝わり、結果を報告するボタンが出ます。\n`
    + '10分待っても相手が来ないときは「相手が来ない」を押してください。',
  ...pair(t, m).notify,
  components: [roomButtons(t, m, room)],
});

export const noRoomsMessage = (env, t) => ({
  content: `${organizerMentions(t)} ⚠️ **試合ごとの部屋を作れませんでした。** ボットの権限が足りません。\n`
    + 'サーバーの管理者に、ボットの準備のページで「ボットをサーバーに入れる」をもう一度押してもらってください。直ると、数分で部屋ができます。\n'
    + '急ぐときは、運営メニューの「結果を直す」から結果を入れられます。',
  ...notifyOnly(organizerIds(t)),
  components: [row(button('運営メニュー', `manage:${t.id}`))],
});

// 呼びかけは参加者のロールで1度だけ。対戦する2人には試合の部屋で届くので、ここでは名前だけを並べる。
// 配信台の2人だけは、見落とさないように1人ずつメンションする
export function roundMessage(env, t, round, at) {
  const matches = openMatches(t.bracket, round.round_index);
  const solo = isSolo(t, round);
  const streamed = (m) => (solo ? !isWaiting(t, m) : round.streamed_match_ids.includes(m.id));
  const lines = matches.map((m) => `${streamed(m) ? '📺 配信台: ' : solo ? '⏳ 順番待ち: ' : ''}${m.isThirdPlace ? '3位決定戦: ' : ''}`
    + (streamed(m) ? `${mention(t, m.player1Id)} vs ${mention(t, m.player2Id)}` : pairText(t, m)));
  const call = everyone(t, at);
  const content = `${call.text}\n**${roundLabel(t.bracket, round.round_index)}を開始します！**${solo ? '\n1試合ずつ配信します。**順番待ちの人は、呼ばれるまで試合を始めないでください。**' : ''}\n${lines.join('\n')}`;
  const wins = winsNeeded(t, matches[0]);
  return {
    // Discordの決まりで2000文字まで。長い名前が多いときは、行の切れ目で止める
    content: content.length > 2000 ? `${content.slice(0, content.lastIndexOf('\n', 1970))}\n…続きは対戦表で確認してください` : content,
    allowed_mentions: {
      ...call.notify.allowed_mentions,
      ...(at.memberRole ? notifyOnly(matches.filter(streamed).flatMap((m) => discordIdsOf(t, [m.player1Id, m.player2Id]))).allowed_mentions : {}),
    },
    embeds: [{
      color: COLOR,
      description: [
        `**BO${wins * 2 - 1}（${wins}本先取）**です${matches.some((m) => m.isThirdPlace) ? `。3位決定戦はBO${t.best_of}` : ''}。`,
        `1. ${solo ? '順番が来ると、' : ''}<#${at.result}> の中に、**2人だけの部屋**ができます。届いた通知から開いてください`,
        '2. どちらかがルームIDを入力すると、相手に伝わります',
        '3. 終わったら、**勝者**が同じ部屋で結果を入力します',
        '',
        `❓ ルールの質問は <#${at.question}> に書くと、AIが答えます。急ぐときは、部屋の「運営を呼ぶ」へ`,
      ].join('\n'),
    }],
    components: [row(bracketButton(env, t))],
  };
}

const roomLink = (t, m) => (threadOf(t, m) ? ` → <#${threadOf(t, m)}>` : '');

export const remindPlayersMessage = (t, m) => ({
  content: `${pair(t, m).text}\n⏰ **開始から20分たちました。** ${roomIdOf(t, m)
    ? '終わっていたら、勝者が結果を入力してください。' : 'まだなら、ルームIDを入力して試合を始めてください。終わっていたら、ルームIDを入れると結果を入力できます。'}`,
  ...pair(t, m).notify,
  components: [roomButtons(t, m, roomIdOf(t, m))],
});

export const remindOrganizersMessage = (env, t, matches) => ({
  content: `${organizerMentions(t)} ⏰ 開始から30分たちましたが、まだ結果が出ていない試合があります。\n`
    + matches.map((m) => `${boldName(t, m.player1Id)} vs ${boldName(t, m.player2Id)}${
      t.walkovers.some((x) => x.match_id === m.id) ? '（不戦勝の申請に返事待ち）' : ''}${roomLink(t, m)}`).join('\n').slice(0, 1900),
  ...notifyOnly(organizerIds(t)),
  components: [row(button('運営メニュー', `manage:${t.id}`), bracketButton(env, t))],
});

// スコアは「player1側-player2側」で入っている
export const scoreText = (m) => (m.isWalkover || !m.score ? '（不戦勝）' : m.score);

// 勝った側を先に書く
function resultLine(t, m) {
  const score = m.isWalkover || !m.score ? '（不戦勝）'
    : ` ${(m.winnerId === m.player1Id ? m.score.split('-') : m.score.split('-').reverse()).join('-')} `;
  return `${matchLabel(t.bracket, m)}: ${boldName(t, m.winnerId)}${score}${escapeMarkdown(nameOf(t, m.loserId))}`;
}

export const resultMessage = (t, m) => ({ content: `✅ ${resultLine(t, m)}` });
export const resultRoomMessage = (t, m) => ({
  content: `✅ ${resultLine(t, m)}\n違っていたら、下のボタンで運営に知らせてください。`,
  components: [row(button('結果が違う', `dispute:${t.id}:${m.id}`), callStaff(t, m))],
});

// 運営が結果を直した知らせ。直したことで相手が変わった・やり直しになった試合も並べる
export function fixMessage(env, t, match, changed) {
  const replay = changed.filter((m) => !isWaiting(t, m));
  const waiting = changed.filter((m) => isWaiting(t, m));
  const line = (m) => `${matchLabel(t.bracket, m)}: ${mention(t, m.player1Id)} vs ${mention(t, m.player2Id)}`;
  const lines = [`✏️ **運営が結果を直しました。** ${match.confirmed ? resultLine(t, match) : `${line(match)} は試合前に戻りました。`}`];
  if (replay.length) lines.push('**次の試合を行ってください。**', ...replay.map(line));
  if (waiting.length) lines.push('**次の試合は、配信の順番を待ってください。**', ...waiting.map(line));
  return {
    content: lines.join('\n').slice(0, 2000),
    ...notifyOnly([match, ...changed].flatMap((m) => discordIdsOf(t, [m.player1Id, m.player2Id]))),
    components: [row(bracketButton(env, t))],
  };
}

// 「結果が違う」。選手2人への投稿と、運営への投稿。書き込む場所は、試合の部屋（無ければ質問用）
const talkPlace = (t, m, at) => `<#${threadOf(t, m) ?? at.question}>`;
export const disputeMessage = (t, match, playerId, at) => ({
  content: `${mention(t, playerId)} から「結果が違う」と連絡がありました。運営に伝えました。\n`
    + `${mention(t, match.player1Id)} ${mention(t, match.player2Id)} 2人とも、正しい結果を ${talkPlace(t, match, at)} に書いてください。`,
  ...notifyOnly(discordIdsOf(t, [match.player1Id, match.player2Id])),
});
const DISPUTES_SHOWN = 5;
// 解決していない「結果が違う」。無ければ空
export function disputeNote(t) {
  const list = disputesOf(t);
  if (!list.length) return '';
  const names = list.slice(0, DISPUTES_SHOWN).map((m) => `・${matchLabel(t.bracket, m)}: ${pairText(t, m)}`);
  if (list.length > DISPUTES_SHOWN) names.push(`・ほか${list.length - DISPUTES_SHOWN}試合`);
  return `\n⚠️ **「結果が違う」と連絡のあった試合が、まだ解決していません。**\n${names.join('\n')}\n`
    + '運営メニューで、結果を直すか、「このままで正しい」にしてください。';
}
// そのうち、直さなくてよい試合を選ぶ部品
export const disputeRows = (t) => selectRows(`okresult:${t.id}`, '「結果が違う」のうち、このままで正しい試合を選ぶ',
  matchOptions(t, disputesOf(t))).slice(0, 1);
export const disputeOkMessage = (t, m) => ({
  content: `${mention(t, m.player1Id)} ${mention(t, m.player2Id)}\n運営が確認しました。**結果はこのままです。**\n${resultLine(t, m)}`,
  ...notifyOnly(discordIdsOf(t, [m.player1Id, m.player2Id])),
});
export const disputeStaffMessage = (t, match, playerId, at) => ({
  content: `${organizerMentions(t)} ${boldName(t, playerId)} から「結果が違う」と連絡がありました。\n`
    + `${matchLabel(t.bracket, match)}: ${boldName(t, match.player1Id)} vs ${boldName(t, match.player2Id)}\n`
    + `2人には、正しい結果を ${talkPlace(t, match, at)} に書くよう伝えました。直すときは、運営メニューの「結果を直す」から。`,
  ...notifyOnly(organizerIds(t)),
  components: [row(button('運営メニュー', `manage:${t.id}`), button('このままで正しい', `okresult:${t.id}:${match.id}`))],
});

// 「運営を呼ぶ」。試合の部屋への投稿と、運営への投稿
const quoted = (text) => text.split('\n').map((line) => `> ${escapeMarkdown(line)}`).join('\n');
export const callMessage = (t, playerId, text) => ({
  content: `${mention(t, playerId)} が運営を呼びました。運営がこの部屋に来るまで、少し待ってください。\n${quoted(text)}`,
});
export const callStaffMessage = (t, match, playerId, text, at) => ({
  content: `${organizerMentions(t)} 🆘 ${boldName(t, playerId)} が運営を呼んでいます。 → ${talkPlace(t, match, at)}\n`
    + `${matchLabel(t.bracket, match)}: ${pairText(t, match)}\n${quoted(text)}`,
  ...notifyOnly(organizerIds(t)),
  components: [row(button('運営メニュー', `manage:${t.id}`))],
});

export const walkoverRow = (t, requestId, name) => row(
  button(`${name} の不戦勝を認める`, `woyes:${t.id}:${requestId}`, SUCCESS),
  button('認めない', `wono:${t.id}:${requestId}`, DANGER),
);

// 不戦勝の申請。相手への呼びかけと、運営への投稿（返事のボタンつき）
export const walkoverMessage = (t, match, me, opponent, at) => ({
  content: `${mention(t, me.id)} が不戦勝を申請しました。\n`
    + `${mention(t, opponent.id)} さん、いる場合はすぐに ${talkPlace(t, match, at)} へ書き込んでください。`,
  ...notifyOnly([opponent.discordId]),
});
export const walkoverStaffMessage = (t, match, requestId, me, opponent, at) => ({
  content: `${organizerMentions(t)} ${boldName(t, me.id)} が不戦勝を申請しました（相手: ${boldName(t, opponent.id)}）。\n`
    + `相手が ${talkPlace(t, match, at)} に来ていないか、確かめてから選んでください。`,
  ...notifyOnly(organizerIds(t)),
  components: [walkoverRow(t, requestId, me.name)],
});

export const walkoverDeniedMessage = (t, requesterId) => ({
  content: `${mention(t, requesterId)} 不戦勝は認められませんでした。試合を行ってください。`,
  ...notifyOnly(discordIdsOf(t, [requesterId])),
});

// ---------------------------------------------------------------------------
// ルール（rules.js）と質問（questions.js）
// ---------------------------------------------------------------------------

// 以前の形の大会にだけある投稿
const NO_RULES = 'ルールはまだ書かれていません。運営メニューの「ルールを変える」から書けます。';
const RULES_TITLE = '大会のルール';
// ルールは埋め込みの項目に入れる（rules.js がそこから読み戻す）
// embeds は rules.js が作る。1つ目には必ず、選んだ内容が入っている
export const rulesMessage = (embeds) => ({
  content: '',
  embeds: embeds.map((e, n) => ({
    ...e,
    ...(n === 0 ? { title: RULES_TITLE } : {}),
    color: COLOR,
    ...(n === embeds.length - 1 ? { footer: { text: 'わからないことは「質問・意見」に書くと、AIがこれを読んで答えます' } } : {}),
  })),
});
export const isRulesMessage = (post) => post.content === NO_RULES || post.embeds[0]?.title === RULES_TITLE;

export const rulesNotice = (channelId) => `📖 **ルールが変わりました。** → <#${channelId}>`;

export const cut = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);
const oneLine = (text, max) => escapeMarkdown(cut(text.replace(/\s+/g, ' '), max));

// どちらも、質問への返信として出す
// 答えや根拠に出てくるサイトのページ。返事に、そこを開くボタンを付ける（about.js の「メニューの「〜」」と合わせる）
const SITE_PAGES = { ランキング: 'ranking', 選手: 'players', 大会: 'tournaments', はじめに: 'guide' };
function siteButtons(env, texts) {
  const pages = Object.entries(SITE_PAGES).filter(([name]) => texts.some((text) => text.includes(`メニューの「${name}」`)));
  return pages.length
    ? [row(...pages.map(([name, path]) => linkButton(`サイトの「${name}」を開く`, `${env.SITE_URL}/${path}/`)))] : [];
}

export const answerMessage = (env, { answer, quotes, channelId, told }) => ({
  content: `${escapeMarkdown(cut(answer, 500))}\n\n`
    + `${quotes.map((q) => `> 根拠: ${oneLine(q, 150)}\n`).join('')}`
    + (told ? 'ルールに書いていないことは、**運営に伝えました。** ここで返事を待っていてください。\n' : '')
    + `-# AIの回答です。間違うこともあるので、<#${channelId}> も確かめてください。最後は運営の判断が優先です。`,
  components: siteButtons(env, [answer, ...quotes]),
});

// 答えられなかった理由。[本人に, 運営に]
const PROBLEMS = {
  unknown: ['ルールからは、はっきりした答えを見つけられませんでした。', 'ルールに、はっきりした答えがありませんでした。'],
  partial: ['', 'ルールから分かるところは、AIが答えました。足りないところを教えてあげてください。'],
  norules: ['ルールからは、はっきりした答えを見つけられませんでした。', 'ルールがまだ書かれていません。'],
  noaccess: ['いまAIが答えられません。', 'ボットに、ルール用チャンネルを見る権限がありません。'],
  empty: ['ルールからは、はっきりした答えを見つけられませんでした。', 'ルール用チャンネルの文字を読めませんでした（画像の文字は読めません）。'],
  unreadable: ['いまAIが答えられません。', 'ボットに、書き込みの本文を読む許可がありません。サーバーの管理者に、ボットの準備のページを開いてもらってください。'],
  quota: ['今日AIが答えられる数を使い切りました。', '今日AIが答えられる数を使い切りました（毎朝9時に戻ります）。それまでは、書き込みをそのままお知らせします。'],
  error: ['いまAIが答えられません。', 'AIがうまく動きませんでした。'],
};
export const unansweredMessage = (problem) => ({
  content: `${PROBLEMS[problem][0]}**運営に伝えました。** ここで返事を待っていてください。`,
});

// post は質問の書き込み
export const askOrganizersMessage = (t, guildId, post, text, { problem, reason }) => ({
  content: `${organizerMentions(t)} ❓ **${problem === 'partial' ? 'AIが一部だけ答えました。' : 'AIが答えられませんでした。'}** <@${post.author.id}> さんの質問です。 → <#${post.channel_id}>\n${
    text ? `${quoted(cut(text, 300))}\n` : ''}${PROBLEMS[problem][1]}\n${reason ? `AIのメモ: ${oneLine(reason, 300)}\n` : ''}`
    + '質問に「返信」して答えてください。ルールにも書き足しておくと、次からはAIが答えます。',
  ...notifyOnly(organizerIds(t)),
  components: [row(
    linkButton('質問を開く', `https://discord.com/channels/${guildId}/${post.channel_id}/${post.id}`),
    button('ルールを変える', `rules:${t.id}`),
  )],
});

// ルールの点検の結果。points は { quote, problem, example }（review.js）
export const reviewMessage = (t, points, { thirdPlace, final }) => {
  const items = [
    ...(thirdPlace ? ['**3位決定戦をするかどうか**\n'
      + 'ルールに「3位」とありますが、設定では3位決定戦が「なし」です。このままだと、対戦表に3位決定戦ができません。\n'
      + '・する: 締切までに、「ルールを変える」→「試合の形式」で、3位決定戦を「する」にする\n'
      + '・しない: 同じところで「しない」にする'] : []),
    ...(final ? ['**決勝は何本先取か**\n'
      + `ルールに試合の本数がありますが、決勝のことが書いてありません。設定では、決勝だけBO${t.final_best_of}（${(t.final_best_of + 1) / 2}本先取）です。\n`
      + '「ルールを変える」→「試合の形式」で、決勝の本数を選んでください。'] : []),
    ...points.map((p) => `「${oneLine(p.quote, 80)}」\n${oneLine(p.problem, 130)}${
      p.example?.trim() ? `\n書き足す例: ${oneLine(p.example, 130)}` : ''}`),
  ];
  if (!items.length) return { content: '📝 AIがルールを読みました。参加者が迷いそうなところは、見つかりませんでした。' };
  return {
    content: '📝 **AIがルールを読みました。参加者が迷いそうなところがあります。**',
    embeds: [{
      color: COLOR,
      description: `${items.map((text, n) => `**${n + 1}.** ${text}`).join('\n\n')}\n\n`
        + '-# AIの点検なので、外れていることもあります。直すかどうかは運営が決めてください。はっきりしないことを聞かれたら、AIは答えずにここで相談します。',
    }],
    components: [row(button('ルールを変える', `rules:${t.id}`), button('運営メニュー', `manage:${t.id}`))],
  };
};

// ---------------------------------------------------------------------------
// 終わり
// ---------------------------------------------------------------------------

export const finishRow = (t) => row(button('結果を確定する', `finish:${t.id}`, PRIMARY));

export const decidedMessage = (env, t) => ({
  content: `${organizerMentions(t)} **全試合が終わりました！** 対戦表を確認して、よければ結果を確定してください。${disputeNote(t)}`,
  ...notifyOnly(organizerIds(t)),
  components: [row(
    ...finishRow(t).components, bracketButton(env, t),
    ...(disputeNote(t) ? [button('運営メニュー', `manage:${t.id}`)] : []),
  )],
});

// 上位の人を、順位ごとに1行ずつ
function podium(t, show) {
  const at = (depth) => t.entrants.filter((e) => e.placement === depth).map((e) => show(e.id)).join(' ');
  const third = at(3);
  return [
    ['🥇 優勝', at(1)], ['🥈 準優勝', at(2)], ['🥉 3位', third], [third ? '4位' : '🥉 ベスト4', at(4)],
  ].filter(([, who]) => who).map(([label, who]) => `${label}: ${who}`);
}

export function finishedMessage(env, t) {
  return {
    content: `**${escapeMarkdown(t.name)} 結果発表**\n${podium(t, (id) => mention(t, id)).join('\n')}\n\nみなさん、おつかれさまでした！\nこの大会のチャンネルは7日後に消えます。記録はサイトに残ります。`,
    ...notifyOnly(t.entrants.filter((e) => e.placement === 1).map((e) => e.discordId)),
    components: [row(siteButton(env, t, 'サイトで結果を見る'))],
  };
}
