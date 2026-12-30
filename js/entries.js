// 大会のカードと、エントリーの案内。
//
// 流れ: draft（準備中） → recruiting（募集中） → running（進行中） → finished（終了）
// 進めるのも申し込むのもDiscordのボット（bot/）で、ここは見せるだけ。

import { entrantIdOfPlayer } from './state.js';
import { escapeHtml, cardThumb, tournamentWhenText } from './util.js';
import { auth } from './auth.js';
import { pathFor } from './router.js';
import { placementLabelOf } from './playerStats.js';
import {
  entrantUnit, entrantCountLabel, entryDeadlineAt, entryState, remainingSlots,
} from './tournamentState.js';

// ---- エントリー締切 ----
//
// 「いつまでに入ればよいか」。開催日とは別に持つ（当日の朝まで受け付ける大会もあれば、
// 前日に締める大会もあるため）。時刻が来るとボットが締め切り、対戦表を作る。

// 残り時間。刻みは、その場面で人が気にする単位までにする ── 先の大会に
// 「あと12日3時間41分」まで出しても読めないし、毎分書き換わって落ち着かない。
function remainingLabel(at) {
  const ms = at.getTime() - Date.now();
  // 過ぎたことは状態の札（js/tournamentState.js の entryState）が言う
  if (ms <= 0) return { text: '', passed: true };

  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return { text: 'まもなく締切', soon: true };
  if (minutes < 60) return { text: `あと${minutes}分`, soon: true };

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return { text: `あと${hours}時間${minutes % 60}分`, soon: hours < 3 };
  }

  const days = Math.floor(hours / 24);
  return { text: days < 3 && hours % 24 ? `あと${days}日${hours % 24}時間` : `あと${days}日` };
}

// 書き換えの間隔。残り1時間を切ったら分単位で動くので短く、それより先は
// 1時間・1日の桁しか動かないので長くしておく。
function repaintDelay(at) {
  return at.getTime() - Date.now() > 3600_000 ? 60_000 : 15_000;
}

// 締切の1行（時刻＋残り時間）。締切が無い大会では null を返す。
//
// 【タイマーの後始末】画面が描き直されるとこの要素はDOMから外れて捨てられる。
// どこかに控えておくと、消えた要素を掴んだままタイマーが回り続けるので、
// 「繋がっていなければ終わり」で自分から畳む。
function deadlineLine(tournament) {
  const at = entryDeadlineAt(tournament);
  if (!at) return null;

  const el = document.createElement('p');
  el.className = 'entry-deadline';

  const paint = () => {
    const left = remainingLabel(at);
    el.textContent = `締切 ${tournamentWhenText(tournament.entryDeadline)}${left.text ? `（${left.text}）` : ''}`;
    el.classList.toggle('is-passed', Boolean(left.passed));
    el.classList.toggle('is-soon', Boolean(left.soon));
  };

  const tick = () => {
    if (!el.isConnected) return;
    paint();
    setTimeout(tick, repaintDelay(at));
  };

  paint();
  setTimeout(tick, repaintDelay(at));
  return el;
}

// ---- 大会のカード ----
//
// ホーム・大会一覧・エントリー状況で、同じ形を使う。上から
//   状態の札 → 大会名 → 日時と人数 → 締切（募集中だけ）→ 自分の成績（エントリー状況だけ）
// 一覧は「どんな大会があるか」を見渡すための場所なので、これ以上は載せない。
// ルールや出場者は大会のページの担当。

// 状態の札。公開前だけは、進行状況ではなく「まだ誰にも見えていない」ことを言う
// （公開前の大会は、その大会の運営の一覧にだけ混ざる。印が無いと、自分の目にも
// 募集が始まったように見える）。
function statusChipHtml(t) {
  const { label, tone } = entryState(t);
  return label
    ? `<span class="status-chip status-${tone}">${escapeHtml(label)}</span>`
    : '<span class="status-chip status-unpublished">未公開</span>';
}

// 人数の一言。募集中は定員と並べて、まだ入れるかどうかが分かる形にする。
function entrantCountText(t) {
  if (t.status !== 'recruiting' && t.status !== 'draft') return `${entrantCountLabel(t)}参加`;
  return t.capacity == null
    ? `${entrantCountLabel(t)}がエントリー中`
    : `${t.entrantCount} / ${t.capacity}${entrantUnit(t)}`;
}

// カードの束を作って返す。
//
//   titleTag      題の見出しの深さ。置く場所の見出しの、1つ下を渡す
//   myPlacements  大会ID → 自分の順位（勝ち上がりの深さ）。渡すと成績を1行添える
//
// カードの中にボタンやリンクを置かないので、カード全体を1つのリンクにできる。
// どこを押しても大会のページへ行くため、スマートフォンでも押し外しにくい。
export function tournamentCards(tournaments, { titleTag = 'h2', myPlacements = null } = {}) {
  const list = document.createElement('div');
  list.className = 'card-grid';

  tournaments.forEach((t) => {
    const card = document.createElement('a');
    card.className = 'card';
    card.href = pathFor('tournament', t.id);

    // 成績が決まるのは終わった大会だけ。進行中であることは、上の札が言っている。
    const placement = myPlacements && t.status === 'finished'
      ? placementLabelOf(t.id, myPlacements.get(t.id) ?? null)
      : null;

    const body = document.createElement('div');
    body.className = 'card-body';
    body.innerHTML = `
      <span class="card-chips">${statusChipHtml(t)}</span>
      <${titleTag} class="card-title">${escapeHtml(t.name)}</${titleTag}>
      <p class="card-meta">
        <span>${escapeHtml(tournamentWhenText(t.date) || '開催日未定')}</span>
        <span>${escapeHtml(entrantCountText(t))}</span>
      </p>
      ${placement ? `<p class="card-my-result">自分の成績: ${escapeHtml(placement)}</p>` : ''}
    `;

    // 締切は日時のすぐ下に。どの大会に急いで入るべきかが、開いて回らなくても分かる。
    const deadline = t.status === 'recruiting' ? deadlineLine(t) : null;
    if (deadline) body.querySelector('.card-meta').after(deadline);

    card.append(body);
    const thumb = cardThumb(t.imageUrl);
    if (thumb) card.append(thumb);
    list.appendChild(card);
  });

  return list;
}

// ---- エントリーの案内（大会のページ） ----

// 自分が入っている出場枠のID（個人戦なら自分の選手ID、チーム戦なら所属チームのID）。
function myEntrantId(tournament) {
  return auth.player ? entrantIdOfPlayer(tournament, auth.player.id) : null;
}

// エントリー済みの人に、本番までの環境づくり（/setup/）を案内する小さな帯。
//
// 【エントリーの前には出さない】これから出るかを決める人に別の誘導を挟むと、
// エントリーの案内が濁る。参加が決まったあと、当日まで時間が残っている
// この瞬間にだけ出す。案内先のページは広告を含むので、なおさら順序を守ること。
//
// 【しつこくしない】閉じたら覚えて、その大会では二度と出さない。エントリー済みの
// 大会は開始までに何度も開かれるので、毎回出ると催促になる。
const SETUP_PROMPT_KEY = 'ignitearena.setupPrompt.dismissed';

function dismissedSetupPrompts() {
  try {
    return new Set(JSON.parse(localStorage.getItem(SETUP_PROMPT_KEY) ?? '[]'));
  } catch {
    return new Set(); // 読めなくても案内が出るだけなので、空で続ける
  }
}

function setupPrompt(tournament) {
  if (!myEntrantId(tournament)) return null; // エントリーした人にだけ
  if (dismissedSetupPrompts().has(tournament.id)) return null;

  const box = document.createElement('aside');
  box.className = 'setup-prompt';

  const text = document.createElement('p');
  text.className = 'setup-prompt-text';
  text.textContent = '本番までにできることがあります。';

  // エントリーの案内より弱く見せるため、ボタンではなくリンクで置く
  const link = document.createElement('a');
  link.className = 'setup-prompt-link';
  link.href = pathFor('setup');
  link.textContent = '対戦環境を整える';

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'setup-prompt-close';
  close.textContent = '×';
  close.setAttribute('aria-label', 'この案内を閉じる');
  close.addEventListener('click', () => {
    const seen = dismissedSetupPrompts();
    seen.add(tournament.id);
    try {
      localStorage.setItem(SETUP_PROMPT_KEY, JSON.stringify([...seen]));
    } catch { /* 保存できなくても、閉じる動作だけは済ませる */ }
    box.remove();
  });

  box.append(text, link, close);
  return box;
}

// 公開前の大会の帯（運営だけが見る）。ページのいちばん上に出す。
//
// 公開はボットが行う。普通は作った直後に公開まで済むので、ここが目に入るのは
// 途中で止まった大会だけ。見た目は公開後とほぼ同じなので、言葉で言い切る。
export function draftNotice() {
  const box = document.createElement('aside');
  box.className = 'draft-notice';

  const title = document.createElement('span');
  title.className = 'draft-notice-title';
  title.textContent = 'この大会はまだ公開されていません';

  const text = document.createElement('p');
  text.className = 'draft-notice-text';
  text.textContent = 'いま見えているのは、この大会の運営だけです。'
    + 'サイトからは公開できないので、Discordのボットで作り直してください。';

  box.append(title, text);
  return box;
}

// 残り枠を知らせ始める数。まだたくさんあるうちは、書いても急ぐ理由にならない。
const FEW_SLOTS = 8;

// 案内の言葉。申し込みはDiscordのボタンで行うので、サイトに来た人が押す場所を
// 探し回らないよう、どこで申し込むのかをページの上で言い切る。
// 【チャンネルとボタンの名前は bot/src/channels.js・messages.js とそろえること】
function entryNoteWords(tournament) {
  if (myEntrantId(tournament)) {
    return ['エントリー済みです', '取り消しは、Discordの「選手連絡」チャンネルからできます。'];
  }
  switch (entryState(tournament).key) {
    case 'full':
      return ['エントリーは定員に達しました'];
    case 'deadline-passed':
      return ['エントリーの締切を過ぎました'];
    default:
      return ['エントリーは、Discordで受け付けています',
        '大会を開いているDiscordサーバーの「エントリー」チャンネルで、「エントリーする」を押すと申し込めます。'];
  }
}

// 大会ページの、エントリーの案内（募集中のあいだだけ）。
//
// この器は読み込み中の仮置きも兼ねる（js/app.js の renderTournamentDetailLoading）。
export function renderEntryNote(containerEl, tournament) {
  containerEl.innerHTML = '';
  containerEl.hidden = tournament?.status !== 'recruiting';
  if (containerEl.hidden) return;

  const box = document.createElement('div');
  box.className = 'entry-note';

  const line = (className, content) => {
    const p = document.createElement('p');
    p.className = className;
    p.textContent = content;
    box.appendChild(p);
  };

  const [main, sub] = entryNoteWords(tournament);
  line('entry-note-text', main);
  if (sub) line('entry-note-sub', sub);

  const deadline = deadlineLine(tournament);
  if (deadline) box.appendChild(deadline);

  const left = remainingSlots(tournament);
  if (left > 0 && left <= FEW_SLOTS) line('entry-note-sub', `残り${left}${entrantUnit(tournament)}です`);

  containerEl.appendChild(box);

  // 環境づくりの案内は、まだ当日まで間に合う「募集中」のあいだだけ
  const prompt = setupPrompt(tournament);
  if (prompt) containerEl.appendChild(prompt);
}
