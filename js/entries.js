// 大会の募集ページと、エントリーの案内。
//
// 流れ: draft（準備中） → recruiting（募集中） → running（進行中） → finished（終了）
// 進めるのも申し込むのもDiscordのボット（bot/）で、ここは見せるだけ。

import { state, entrantIdOfPlayer } from './state.js';
import { escapeHtml, cardThumb, skeletonCards, tournamentWhenText } from './util.js';
import { auth, canManageTournament } from './auth.js';
import { pathFor } from './router.js';
import { entrantUnit, entryDeadlineAt, remainingSlots } from './tournamentState.js';
import * as db from './db.js';

// ---- エントリー締切 ----
//
// 「いつまでに入ればよいか」。開催日とは別に持つ（当日の朝まで受け付ける大会もあれば、
// 前日に締める大会もあるため）。時刻が来るとボットが締め切り、対戦表を作る。

const DEADLINE_FORMAT = {
  year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short',
  hour: '2-digit', minute: '2-digit',
};

// 「2026/8/15(金) 21:00」。見る人の地域時刻に直して出す（DBは timestamptz）。
export function entryDeadlineText(tournament) {
  const at = entryDeadlineAt(tournament);
  return at ? at.toLocaleString('ja-JP', DEADLINE_FORMAT) : '';
}

// 残り時間。刻みは、その場面で人が気にする単位までにする ── 3日先の大会に
// 「あと2日3時間41分」まで出しても読めないし、毎分書き換わって落ち着かない。
function remainingLabel(at) {
  const ms = at.getTime() - Date.now();
  // 言い方はバッジ（js/tournamentState.js の entryState）とそろえる。
  // 同じ画面に「過ぎました」と「過ぎています」が並ぶと、別の話に見える。
  if (ms <= 0) return { text: '締切時刻を過ぎています', passed: true };

  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return { text: 'まもなく締切', soon: true };
  if (minutes < 60) return { text: `あと${minutes}分`, soon: true };

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return { text: `あと${hours}時間${minutes % 60}分`, soon: hours < 3 };
  }

  const days = Math.floor(hours / 24);
  return { text: `あと${days}日${hours % 24}時間` };
}

// 書き換えの間隔。残り1時間を切ったら分単位で動くので短く、それより先は
// 1時間・1日の桁しか動かないので長くしておく。
function repaintDelay(at) {
  return at.getTime() - Date.now() > 3600_000 ? 60_000 : 15_000;
}

// 締切の表示（時刻＋残り時間）。締切が無い大会では null を返す。
//
// 【タイマーの後始末】画面が描き直されるとこの要素はDOMから外れて捨てられる。
// どこかに控えておくと、消えた要素を掴んだままタイマーが回り続けるので、
// 「繋がっていなければ終わり」で自分から畳む。
function entryDeadlineElement(tournament) {
  const at = entryDeadlineAt(tournament);
  if (!at) return null;

  const box = document.createElement('div');
  box.className = 'entry-deadline';

  const chip = document.createElement('span');
  chip.className = 'entry-deadline-chip';

  const paint = () => {
    const left = remainingLabel(at);
    chip.textContent = `エントリー締切 ${at.toLocaleString('ja-JP', DEADLINE_FORMAT)}（${left.text}）`;
    chip.classList.toggle('is-passed', Boolean(left.passed));
    chip.classList.toggle('is-soon', Boolean(left.soon));
  };

  const tick = () => {
    if (!box.isConnected) return;
    paint();
    setTimeout(tick, repaintDelay(at));
  };

  paint();
  setTimeout(tick, repaintDelay(at));

  box.append(chip);
  return box;
}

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
  text.textContent = 'いま見えているのは運営だけで、選手とゲストには大会一覧にも共有リンクにも出ません。'
    + '大会の公開はサイトからはできません。Discordのボットで作り直してください。';

  box.append(title, text);
  return box;
}

// 大会ページの、エントリーの案内（募集中のあいだだけ）。
//
// 申し込みはDiscordのボタンで行う。サイトに来た人が押す場所を探し回らないよう、
// どこで申し込むのかをページの上で言い切り、締切と残り枠を添える。
// この器は読み込み中の仮置きも兼ねる（js/app.js の renderTournamentDetailLoading）。
export function renderEntryNote(containerEl, tournament) {
  containerEl.innerHTML = '';
  containerEl.hidden = tournament?.status !== 'recruiting';
  if (containerEl.hidden) return;

  const box = document.createElement('div');
  box.className = 'entry-note';

  const text = document.createElement('p');
  text.className = 'entry-note-text';
  text.textContent = myEntrantId(tournament)
    ? 'エントリー済みです。取り消しと名前の変更は、Discordの大会チャンネルからできます。'
    : 'エントリーは、Discordの大会チャンネルにあるボタンから受け付けています。';
  box.appendChild(text);

  const deadline = entryDeadlineElement(tournament);
  if (deadline) box.appendChild(deadline);

  const left = remainingSlots(tournament);
  if (left !== null && left > 0) {
    const slots = document.createElement('p');
    slots.className = 'entry-note-slots';
    slots.textContent = `残り${left}${entrantUnit(tournament)}`;
    box.appendChild(slots);
  }
  containerEl.appendChild(box);

  // 環境づくりの案内は、まだ当日まで間に合う「募集中」のあいだだけ
  const prompt = setupPrompt(tournament);
  if (prompt) containerEl.appendChild(prompt);
}

// 募集ページ。運営には準備中の大会も見せる。
//
// 一覧は「どの大会があるか」を見渡すための場所なので、大会名・画像・開催日だけを
// 出す。定員やルール、参加者は詳細ページの担当。
export function renderRecruitPage(containerEl) {
  containerEl.innerHTML = '';

  // 準備中は、その大会の運営にだけ並べる（そもそもDBが他の人には返さない）。
  const visible = state.tournaments.filter((t) =>
    t.status === 'recruiting' || (t.status === 'draft' && canManageTournament(t.id)));

  if (visible.length === 0) {
    // まだ届いていないだけかもしれないので、そのときは仮置きを出す
    // （「募集中の大会はありません」を読み込み中に出すと、来た人を追い返す）。
    if (!db.hasLoadedOnce()) {
      containerEl.appendChild(skeletonCards(3));
      return;
    }
    containerEl.innerHTML = '<p class="empty-hint">募集中の大会はありません。</p>';
    return;
  }

  // カードの形は募集・大会履歴・お知らせで共通（css の .card 系）
  const list = document.createElement('div');
  list.className = 'card-grid';

  visible.forEach((t) => {
    // カードの中にボタンやリンクを置かないので、カード全体を1つのリンクにできる。
    // どこを押しても詳細へ行くため、スマートフォンでも押し外しにくい。
    const card = document.createElement('a');
    card.className = 'card';
    card.href = pathFor('tournament', t.id);

    const body = document.createElement('div');
    body.className = 'card-body';
    // 公開前の大会には「未公開」を付ける。これは進行状況（募集中・進行中・終了）
    // ではなく、誰に見えているかの印 ── この一覧は運営に限り自分の未公開の大会も
    // 混ぜて並べるので、印が無いと自分の目にも募集が始まったように見える。
    // 開いた先ではページ先頭の帯（draftNotice）が同じことを詳しく言う。
    body.innerHTML = `
      <h2 class="card-title">${escapeHtml(t.name)}</h2>
      <p class="card-date">${escapeHtml(tournamentWhenText(t.date) || '開催日未定')}</p>
      ${t.status === 'draft' ? '<span class="status-chip status-unpublished">未公開</span>' : ''}
    `;

    // 締切は開催日のすぐ下に。一覧に出す数少ない値なのは、どの大会に急いで
    // 入るべきかが、開いて回らなくても分かるようにするため。
    const deadline = t.status === 'recruiting' ? entryDeadlineElement(t) : null;
    if (deadline) body.querySelector('.card-date').after(deadline);

    card.append(cardThumb(t.imageUrl, t.name), body);
    list.appendChild(card);
  });

  containerEl.appendChild(list);
}
