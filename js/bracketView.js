import {
  state, getEntrantName, getEntrantMemberNames, getEntrantMemberIds,
  entrantIdOfPlayer, roundState, isRoundStarted, isStreamedMatch,
} from './state.js';
import { thirdPlaceMatchOf } from './bracket.js';
import { characterRowArtElement } from './characters.js';
import { auth } from './auth.js';
import { attachBracketZoom } from './bracketZoom.js';
import { pathFor } from './router.js';

// 1回戦（葉ノード）1枠あたりの高さ。深いラウンドほど 2^round 倍のスロット高さになり、
// 実際のトーナメント表のように中央揃えで配置される。
//
// 狭い画面では詰める。32枠の表は 32×100px＝3200px あり、拡大縮小できるようになった
// 今でも、引いて全体を見るときに縦へ間延びして読みにくい。対戦カードそのものは
// 70pxほどなので、葉を60pxまで詰めてもカードは重ならない
// （1回戦の枠は葉2つ分＝120pxある）。
const LEAF_ROW_HEIGHT_PX = 100;
const LEAF_ROW_HEIGHT_NARROW_PX = 60;

// 「狭い画面」の境目。css/style.css の対戦表まわりのメディアクエリと同じ値にすること
// （片方だけ動かすと、列の幅と枠の高さが食い違う）。
const NARROW_QUERY = '(max-width: 640px)';

function isNarrowScreen() {
  return window.matchMedia(NARROW_QUERY).matches;
}

function leafRowHeight() {
  return isNarrowScreen() ? LEAF_ROW_HEIGHT_NARROW_PX : LEAF_ROW_HEIGHT_PX;
}

// 対戦表の見せ方。
//
//   tree    横に伸びる本来の対戦表。勝ち上がりの枝がそのまま見える
//   rounds  回戦ごとに1列で積む一覧。1試合ずつ大きく読める
//
// 既定はどの画面でも tree。表を見に来た人がいちばん見たいのは勝ち上がりの枝なので、
// 画面が狭いというだけで形を組み替えない。狭さには倍率で応じる（地図と同じで、
// 全体を眺めてから寄る。js/bracketZoom.js）。
//
// rounds は「いまの回戦の対戦カードだけを大きく読みたい」ときのための形として残す。
// 対戦カードそのもの（名前・シード・ゲームカウント・地模様）は tree と同じものを
// 並べるので、見た目の作りは変わらない ── 並べ方だけを変えている。
//
// 選択はページを開いているあいだ覚えておく。回戦が進むたびに描き直されるので、
// そのつど既定へ戻ると、選んだ形が勝手に元へ戻ってしまう。
let viewModeChoice = null;

function effectiveViewMode() {
  return viewModeChoice ?? 'tree';
}

// 回戦ごと表示で開いている回戦。大会が変わったら選び直す。
let openRound = { tournamentId: null, index: 0 };

let lastRenderArgs = null;

// いま画面に出ている対戦表の拡大縮小（js/bracketZoom.js）と、その倍率・位置。
// 表は更新のたびに丸ごと作り直されるので、作り直す直前にここへ控えて、描いたあとに
// 戻す ── そうしないと、見ていたところが更新のたびに左上へ飛んでしまう。
let activeZoom = null;
let savedTreeView = { tournamentId: null, scale: 1, left: 0, top: 0 };

function redraw() {
  if (!lastRenderArgs) return;
  renderBracket(lastRenderArgs.tournamentId, lastRenderArgs.containerEl);
}

// 詰める・詰めないの境目をまたいだときだけ描き直す（列の幅はcss、枠の高さはjsが
// 持っているので、片方だけ変わると表が食い違う）。resize では画面を回さなくても
// アドレスバーの出入りで何度も飛んでくるが、こちらは境目を越えたときにしか鳴らない。
// 倍率と位置は描き直しをまたいで引き継ぐので、見ている場所は変わらない。
window.matchMedia(NARROW_QUERY).addEventListener('change', redraw);

function slotPlacement(roundIndex, matchIndex) {
  const rowSpan = 2 ** (roundIndex + 1);
  const rowStart = matchIndex * rowSpan + 1;
  return { rowStart, rowSpan };
}

// 確定済みスコア文字列 "3-1" を [player1のスコア, player2のスコア] に分解する。
function playerScores(match) {
  if (!match.score || typeof match.score !== 'string') return [null, null];
  const parts = match.score.split('-');
  if (parts.length !== 2) return [null, null];
  return [parts[0].trim(), parts[1].trim()];
}

// 選手名からその人のプロフィールへ。対戦相手がどんな選手なのかは、対戦表を見て
// いちばん気になるところなので、名前をそのまま入口にする。
// 誰が入るか決まっていない枠（TBD）は押せない文字のままにする。
function playerNameLink(playerId, name) {
  if (!playerId) {
    const span = document.createElement('span');
    span.textContent = name;
    return span;
  }

  const link = document.createElement('a');
  link.className = 'player-name-link';
  link.href = pathFor('player', playerId);
  link.textContent = name;
  link.title = `${name} のプロフィール`;
  return link;
}

// Challonge風の1行（シード番号・名前・スコア枠）を作る。
// チーム戦では name にチーム名が入り、members にメンバー名が並ぶ。
// memberIds は members と同じ並び（個人戦はその選手1人）。
//
// showScore=false は対戦表の外（大会詳細の参加メンバー一覧）から使うときの形。
// スコアを入れる場所が無い。
function buildPlayerRow({
  seed, name, members = [], memberIds = [], isWinner, showScore = true,
}) {
  const row = document.createElement('div');
  row.className = 'match-player' + (isWinner ? ' winner' : '');

  const seedBadge = document.createElement('span');
  seedBadge.className = 'seed-badge';
  if (seed != null) seedBadge.textContent = seed;
  else seedBadge.classList.add('seed-badge-empty');

  // チーム名だけだと誰が出ているか分からないので、メンバー名を小さく添える
  const nameEl = document.createElement('div');
  nameEl.className = 'player-name';
  if (members.length > 0) {
    // チーム名は選手ではないので押せない。プロフィールへ行けるのはメンバーの名前
    const teamName = document.createElement('span');
    teamName.className = 'entrant-team-name';
    teamName.textContent = name;

    const memberLine = document.createElement('span');
    memberLine.className = 'entrant-members';
    members.forEach((memberName, i) => {
      if (i > 0) memberLine.append(document.createTextNode(' / '));
      memberLine.appendChild(playerNameLink(memberIds[i], memberName));
    });

    nameEl.append(teamName, memberLine);
  } else {
    nameEl.appendChild(playerNameLink(memberIds[0], name));
  }

  const scoreSpan = document.createElement('span');
  scoreSpan.className = 'player-score';

  row.append(seedBadge, nameEl);
  if (showScore) row.appendChild(scoreSpan);

  // 誰と当たるのかは名前だけでは掴みにくい。ランキングの行と同じように、その枠の
  // メインキャラクターを地模様として敷いておく（登録していない枠には何も出さない）。
  const art = characterRowArtElement(
    memberIds.map((pid) => state.players.find((p) => p.id === pid)?.mainCharacters?.[0]),
  );
  if (art) {
    row.classList.add('has-match-art');
    row.appendChild(art);
  }

  return { row, scoreSpan, nameEl };
}

// 参加メンバー一覧（大会詳細）の1枠。対戦カードと同じ行をそのまま使う。
//
// 同じ大会の「誰が出ているか」を2通りの見た目で見せると、対戦表で覚えた顔ぶれと
// 一覧の顔ぶれが結び付かない。シード番号・名前・メンバー・キャラクターの地模様まで
// 対戦表と揃えておけば、一覧で見た枠がそのまま表の中で見つかる。
//
// seed に null を渡すとバッジは空欄になる（シードが決まる前の募集中の大会）。
export function buildEntrantRow(tournamentId, entrantId, seed = null) {
  const { row } = buildPlayerRow({
    seed,
    name: getEntrantName(tournamentId, entrantId),
    members: getEntrantMemberNames(tournamentId, entrantId),
    memberIds: getEntrantMemberIds(tournamentId, entrantId),
    showScore: false,
  });

  const box = document.createElement('div');
  box.className = 'match-box entrant-card';
  box.appendChild(row);
  return box;
}

function drawConnectorLines(bracket, wrapper, matchElements) {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.classList.add('bracket-lines');
  svg.setAttribute('width', wrapper.scrollWidth);
  svg.setAttribute('height', wrapper.scrollHeight);

  const wrapperRect = wrapper.getBoundingClientRect();

  bracket.rounds.forEach((round) => {
    round.matches.forEach((match) => {
      if (!match.nextMatchId) return;
      const fromEl = matchElements.get(match.id);
      const toEl = matchElements.get(match.nextMatchId);
      if (!fromEl || !toEl) return;

      const fromRect = fromEl.getBoundingClientRect();
      const toRect = toEl.getBoundingClientRect();
      const startX = fromRect.right - wrapperRect.left;
      const startY = fromRect.top + fromRect.height / 2 - wrapperRect.top;
      const endX = toRect.left - wrapperRect.left;
      const endY = toRect.top + toRect.height / 2 - wrapperRect.top;
      const midX = (startX + endX) / 2;

      const path = document.createElementNS(svgNS, 'path');
      path.setAttribute('class', 'connector-line');
      path.setAttribute('d', `M ${startX} ${startY} H ${midX} V ${endY} H ${endX}`);
      svg.appendChild(path);
    });
  });

  wrapper.appendChild(svg);
}

// 自分の対戦に添える1行。始まったことが対戦表の上でも分かるようにする
// （回戦の見出しまで目を上げなくてよい）。
function resultStatusLine(tournamentId, roundIndex) {
  const started = isRoundStarted(tournamentId, roundIndex);

  const line = document.createElement('div');
  line.className = 'match-status result-status' + (started ? ' is-live' : '');
  line.textContent = started ? '試合開始' : '運営の開始待ち';
  return line;
}

// 「いま行われている回戦」かどうか。開始済みで、まだ確定していない対戦が残っている
// 回戦を指す。配信台の色分けに使う（終わった回戦とこれからの回戦は落ち着いた色にする）。
function isRoundInProgress(tournamentId, roundIndex, round) {
  if (!isRoundStarted(tournamentId, roundIndex)) return false;
  return round.matches.some((m) => !m.confirmed && !m.isBye);
}

// まだ終わっていない自分の対戦を1つ探す。早い回戦から見ていくので、
// 見つかるのは「いま戦っている（これから戦う）試合」になる。
// BYE は生成時点で確定済みなので、ここには出てこない。
function findOwnMatch(tournament, bracket) {
  const myEntrant = entrantIdOfPlayer(tournament, auth.player?.id);
  if (!myEntrant) return null;

  for (let roundIndex = 0; roundIndex < bracket.rounds.length; roundIndex += 1) {
    const round = bracket.rounds[roundIndex];
    const match = round.matches.find(
      (m) => !m.confirmed && (m.player1Id === myEntrant || m.player2Id === myEntrant),
    );
    if (match) return { match, round, roundIndex, myEntrant };
  }
  return null;
}

// 画面の下端に貼り付ける「あなたの対戦」。
//
// 対戦表は縦にも横にも長く、回戦が進むほど自分の枠は端に寄っていく。表の中から
// 自分を探させる代わりに、相手と、始まっているかどうかをここに出しておく。
//
// CSS で position: fixed にしているが、対戦表のページ（#view-bracket）の中に
// 置いてあるので、他のページへ移れば hidden と一緒に消える。
function ownMatchBar(tournament, tournamentId, bracket) {
  const own = findOwnMatch(tournament, bracket);
  if (!own) return null;

  const { match, round, roundIndex, myEntrant } = own;

  const bar = document.createElement('div');
  bar.className = 'own-match-bar';

  // 帯は画面の幅いっぱいに敷き、中身だけ本文と同じ幅に収める
  const panel = document.createElement('div');
  panel.className = 'own-match-panel';
  bar.appendChild(panel);

  const label = document.createElement('span');
  label.className = 'own-match-label';
  label.textContent = 'あなたの対戦';

  const roundChip = document.createElement('span');
  roundChip.className = 'own-match-round';
  // 三位決定戦は決勝と同じ回戦に属しているので、回戦名（F）ではなく試合の名前を出す
  roundChip.textContent = match.isThirdPlace ? '3位決定戦' : round.name;

  const opponentId = match.player1Id === myEntrant ? match.player2Id : match.player1Id;
  const vs = document.createElement('span');
  vs.className = 'own-match-vs';
  vs.textContent = opponentId
    ? `vs ${getEntrantName(tournamentId, opponentId)}`
    : '対戦相手はまだ決まっていません';

  panel.append(label, roundChip, vs);

  // 開始したかどうかを添える。この帯はページのどこを見ていても出ているので、
  // 対戦表を開いていない人にも合図がここで届く。
  // 相手が決まっていないうちは出さない（「試合開始」と並ぶと食い違って見える）。
  if (!opponentId) return bar;
  const started = isRoundStarted(tournamentId, roundIndex);
  const status = document.createElement('span');
  status.className = 'own-match-status' + (started ? ' is-live' : '');
  status.textContent = started ? '試合開始' : '運営の開始待ち';
  panel.appendChild(status);

  return bar;
}

function renderMatchBox(tournament, tournamentId, roundIndex, match, seedOf, roundInProgress) {
  const box = document.createElement('div');
  box.className = 'match-box';
  if (match.confirmed) box.classList.add('confirmed');
  if (match.isBye) box.classList.add('bye');
  if (match.isWalkover) box.classList.add('walkover');

  const streamed = isStreamedMatch(tournamentId, roundIndex, match.id);
  if (streamed) {
    box.classList.add('streamed');
    // いま行われている回戦の配信台だけを目立つ色にする。終わった回戦や、
    // これから始まる回戦の配信台まで同じ色だと、どこが今の配信か分からない。
    if (!roundInProgress) box.classList.add('streamed-idle');
    const tag = document.createElement('div');
    tag.className = 'stream-tag';
    tag.textContent = '配信台';
    box.appendChild(tag);
  }

  // BYE（不戦勝）はラベルを出さず、進出した選手・チームの名前だけをそのまま表示する。
  if (match.isBye) {
    const byeRow = buildPlayerRow({
      seed: seedOf(match.winnerId),
      name: getEntrantName(tournamentId, match.winnerId),
      members: getEntrantMemberNames(tournamentId, match.winnerId),
      memberIds: getEntrantMemberIds(tournamentId, match.winnerId),
      isWinner: true,
    });
    box.appendChild(byeRow.row);
    return box;
  }

  // player1Id / player2Id に入っているのは「出場枠」のID。チーム戦ではチームのIDになる
  // （フィールド名は保存済みのブラケットJSONと合わせるため変えていない）。
  const p1 = match.player1Id;
  const p2 = match.player2Id;
  const name1 = p1 ? getEntrantName(tournamentId, p1) : 'TBD';
  const name2 = p2 ? getEntrantName(tournamentId, p2) : 'TBD';

  const r1 = buildPlayerRow({
    seed: p1 ? seedOf(p1) : null,
    name: name1,
    members: getEntrantMemberNames(tournamentId, p1),
    memberIds: getEntrantMemberIds(tournamentId, p1),
    isWinner: match.winnerId && match.winnerId === p1,
  });
  const r2 = buildPlayerRow({
    seed: p2 ? seedOf(p2) : null,
    name: name2,
    members: getEntrantMemberNames(tournamentId, p2),
    memberIds: getEntrantMemberIds(tournamentId, p2),
    isWinner: match.winnerId && match.winnerId === p2,
  });

  // 自分がいる側の行に薄い地色を敷いて、対戦表の中の自分を見つけやすくする。
  const myEntrant = entrantIdOfPlayer(tournament, auth.player?.id);
  if (myEntrant) {
    if (myEntrant === p1) r1.nameEl.classList.add('own-match-row');
    if (myEntrant === p2) r2.nameEl.classList.add('own-match-row');
  }

  box.appendChild(r1.row);
  box.appendChild(r2.row);

  if (match.confirmed) {
    if (match.isWalkover) {
      const winnerRow = match.winnerId === p1 ? r1 : r2;
      const loserRow = match.winnerId === p1 ? r2 : r1;
      winnerRow.scoreSpan.textContent = 'W';
      loserRow.scoreSpan.textContent = 'L';
      box.title = '不戦勝';
    } else {
      const [s1, s2] = playerScores(match);
      r1.scoreSpan.textContent = s1 ?? '';
      r2.scoreSpan.textContent = s2 ?? '';
    }
    return box;
  }

  if (!p1 || !p2) {
    const status = document.createElement('div');
    status.className = 'match-status';
    status.textContent = '対戦カード未確定';
    box.appendChild(status);
    return box;
  }

  // 自分が戦っている対戦なら、いま何を待っているのかを1行で出す
  if (myEntrant && (myEntrant === p1 || myEntrant === p2)) {
    box.appendChild(resultStatusLine(tournamentId, roundIndex));
  }
  return box;
}

// 回戦が始まったかどうかと、配信台の数。ラウンドの見出しの下に置く。
function roundStatus(tournamentId, roundIndex, round) {
  const wrap = document.createElement('div');
  wrap.className = 'round-controls';

  const started = isRoundStarted(tournamentId, roundIndex);
  const status = document.createElement('span');
  const { finished } = roundProgress(round);
  status.className = 'round-status' + (started && !finished ? ' started' : '');
  status.textContent = finished ? '終了' : started ? '進行中' : '開始待ち';
  wrap.appendChild(status);

  const streamCount = roundState(tournamentId, roundIndex).streamedMatchIds.length;
  if (streamCount > 0) {
    const note = document.createElement('span');
    note.className = 'round-stream-note';
    note.textContent = `配信台 ${streamCount}試合`;
    wrap.appendChild(note);
  }
  return wrap;
}

// ---- 回戦ごとの一覧（狭い画面の既定） ----
//
// 対戦表を1回戦ずつに切り分けて、縦に積むだけの形。横スクロールが要らず、
// 枝を描くための空白も生まれないので、20枠の大会でも指1本で端まで読める。
//
// 勝ち上がりの枝は見えなくなるが、その代わりに回戦の札（タブ）で行き来できる。
// 「いま自分はどこにいるか」は画面下端の「あなたの対戦」が受け持っているので、
// この一覧が担うのは「この回戦で誰と誰が当たっているか」だけでよい。

// 回戦の呼び名。表の中の見出し（.round-header）は R1 / SF / F と短くしてあるが、
// こちらは選ぶための札なので、そのまま日本語で言う。
function roundLabel(bracket, roundIndex) {
  const fromEnd = bracket.totalRounds - roundIndex;
  if (fromEnd === 1) return '決勝';
  if (fromEnd === 2) return '準決勝';
  if (fromEnd === 3) return '準々決勝';
  return `${roundIndex + 1}回戦`;
}

// その回戦の進み具合。数えるのは実際に行われる対戦だけで、不戦勝は別に添える
// （BYEは生成時点で確定済みなので、混ぜると「16試合中12試合が確定」のような、
// 何も起きていないのに終わりかけに見える数字になる）。
function roundProgress(round) {
  const byes = round.matches.filter((m) => m.isBye).length;
  const played = round.matches.filter((m) => !m.isBye);
  const done = played.filter((m) => m.confirmed).length;
  return { byes, total: played.length, done, finished: done === played.length };
}

// 最初に開く回戦。まだ終わっていない回戦のうち、いちばん早いもの＝いま動いている回戦。
// 全部終わっていれば決勝（最後の回戦）を出す。
function currentRoundIndex(bracket) {
  const i = bracket.rounds.findIndex((round) => !roundProgress(round).finished);
  return i === -1 ? bracket.rounds.length - 1 : i;
}

// いま開いている回戦。大会が変わったとき（と、まだ何も選んでいないとき）は
// 進行中の回戦から始める。人が札を押して選んだ回戦は、描き直しをまたいで残す。
function openRoundIndex(tournamentId, bracket) {
  if (openRound.tournamentId !== tournamentId) {
    openRound = { tournamentId, index: currentRoundIndex(bracket) };
  }
  return Math.min(openRound.index, bracket.rounds.length - 1);
}

// 回戦を選ぶ札。どの回戦がどこまで進んだかが、開かなくても分かるようにする。
function roundTabs(tournamentId, bracket, activeIndex) {
  const tabs = document.createElement('div');
  tabs.className = 'bracket-round-tabs';

  bracket.rounds.forEach((round, i) => {
    const { done, total, finished } = roundProgress(round);

    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'bracket-round-tab';
    if (i === activeIndex) tab.classList.add('is-active');
    if (finished) tab.classList.add('is-done');
    tab.setAttribute('aria-pressed', String(i === activeIndex));

    const name = document.createElement('span');
    name.className = 'bracket-round-tab-name';
    name.textContent = round.name;

    const count = document.createElement('span');
    count.className = 'bracket-round-tab-count';
    count.textContent = total === 0 ? '—' : `${done}/${total}`;

    tab.append(name, count);
    tab.addEventListener('click', () => {
      openRound = { tournamentId, index: i };
      redraw();
    });
    tabs.appendChild(tab);
  });

  return tabs;
}

// 前後の回戦への送り。札は上にあるので、読み終えた下からも戻れるようにする。
function roundStepper(tournamentId, bracket, activeIndex) {
  const nav = document.createElement('div');
  nav.className = 'bracket-round-nav';

  const step = (delta, text) => {
    const i = activeIndex + delta;
    if (i < 0 || i >= bracket.rounds.length) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-secondary';
    btn.textContent = text.replace('%s', roundLabel(bracket, i));
    btn.addEventListener('click', () => {
      openRound = { tournamentId, index: i };
      redraw();
      // 送った先の先頭から読ませる。押した場所（一覧の下）のままだと、
      // 切り替わったことに気づかないまま途中の対戦を見ることになる。
      lastRenderArgs?.containerEl.querySelector('.bracket-rounds')
        ?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
    nav.appendChild(btn);
  };

  step(-1, '← %s');
  step(1, '%s →');
  return nav;
}

function renderRoundList(ctx, containerEl) {
  const { tournament, tournamentId, bracket, seedOf } = ctx;

  const wrap = document.createElement('div');
  wrap.className = 'bracket-rounds';

  const activeIndex = openRoundIndex(tournamentId, bracket);
  const round = bracket.rounds[activeIndex];
  const { byes, total, done } = roundProgress(round);

  wrap.appendChild(roundTabs(tournamentId, bracket, activeIndex));

  const head = document.createElement('div');
  head.className = 'bracket-round-head';

  const title = document.createElement('h2');
  title.className = 'bracket-round-name';
  title.textContent = roundLabel(bracket, activeIndex);

  const note = document.createElement('p');
  note.className = 'bracket-round-note';
  note.textContent = total === 0
    ? `不戦勝 ${byes}枠`
    : `${total}試合中 ${done}試合が確定${byes > 0 ? `・不戦勝 ${byes}枠` : ''}`;

  head.append(title, note);
  wrap.appendChild(head);

  // 開始と配信台の表示は表と同じもの。列の高さをそろえる必要が無いので、
  // ここでは横に並べる（.bracket-rounds の中だけ形が変わる。css/style.css）。
  wrap.appendChild(roundStatus(tournamentId, activeIndex, round));

  const roundInProgress = isRoundInProgress(tournamentId, activeIndex, round);

  const list = document.createElement('div');
  list.className = 'bracket-round-list';

  round.matches.forEach((match) => {
    const item = document.createElement('div');
    item.className = 'bracket-round-item';

    // 三位決定戦は決勝と同じ回戦に混ざっている。表では独立した列に出して
    // 見分けているので、こちらでは名前を添えて同じことをする。
    if (match.isThirdPlace) {
      const label = document.createElement('span');
      label.className = 'bracket-round-item-label';
      label.textContent = '3位決定戦';
      item.appendChild(label);
    }

    item.appendChild(renderMatchBox(
      tournament, tournamentId, activeIndex, match, seedOf, roundInProgress,
    ));
    list.appendChild(item);
  });

  wrap.appendChild(list);
  wrap.appendChild(roundStepper(tournamentId, bracket, activeIndex));
  containerEl.appendChild(wrap);
}

// ---- 見せ方の切り替え ----
//
// 既定はトーナメント表（枝ごと）。ただし「いまの回戦で誰と誰が当たっているか」だけを
// 大きく読みたいことはあるので、回戦ごとの一覧にも切り替えられるようにしておく。
function viewModeToggle(mode) {
  const wrap = document.createElement('div');
  wrap.className = 'bracket-view-toggle';
  wrap.setAttribute('role', 'group');
  wrap.setAttribute('aria-label', '対戦表の見せ方');

  const add = (value, text, title) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'bracket-view-btn' + (mode === value ? ' is-active' : '');
    btn.textContent = text;
    btn.title = title;
    btn.setAttribute('aria-pressed', String(mode === value));
    btn.addEventListener('click', () => {
      if (viewModeChoice === value) return;
      viewModeChoice = value;
      redraw();
    });
    wrap.appendChild(btn);
  };

  // 既定（トーナメント表）を左に置く。押す前にどちらが今の形かが分かるように、
  // 並びと選ばれている印を揃えておく。
  add('tree', 'トーナメント表', '勝ち上がりの枝ごと見ます。つまむと拡大・縮小できます');
  add('rounds', '回戦ごと', '選んだ回戦の対戦カードだけを縦に並べます');
  return wrap;
}

// ---- 拡大縮小の操作 ----
//
// つまむ・Ctrl＋ホイールを知らなくても倍率を変えられるように、表の右下に置く。
// 出すのは3つだけ ── 引く・寄る・全体。地図と同じ並びなので、押す前に分かる。
function zoomControls(zoom) {
  const wrap = document.createElement('div');
  wrap.className = 'bracket-zoom';
  wrap.setAttribute('role', 'group');
  wrap.setAttribute('aria-label', '対戦表の拡大・縮小');

  const add = (text, label, onClick) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'bracket-zoom-btn';
    btn.textContent = text;
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.addEventListener('click', onClick);
    wrap.appendChild(btn);
  };

  add('−', '縮小', () => zoom.zoomBy(1 / 1.4));
  add('＋', '拡大', () => zoom.zoomBy(1.4));
  add('全体', '表全体が入る大きさにする', () => zoom.fit());
  return wrap;
}

// 操作の説明を1行だけ添える。つまめること自体に気づかないと、大きな表は
// 「端まで送れない読みにくい表」のままになる。
// 指の画面とマウスの画面で言うことが違うので、両方を書いて css で出し分ける。
function zoomHint() {
  const hint = document.createElement('p');
  hint.className = 'bracket-zoom-hint';

  const touch = document.createElement('span');
  touch.className = 'for-touch';
  touch.textContent = '2本指でつまむと拡大・縮小、1本指でなぞると表を動かせます。';

  const mouse = document.createElement('span');
  mouse.className = 'for-mouse';
  mouse.textContent = 'Ctrl（⌘）＋ホイールで拡大・縮小、掴んで動かせます。';

  hint.append(touch, mouse);
  return hint;
}

export function renderBracket(tournamentId, containerEl) {
  // 同じ大会の描き直しでは、いま見ている倍率と位置を引き継ぐ。
  // 対戦表は Realtime の更新（他の画面の変更でも飛んでくる）のたびに丸ごと
  // 作り直されるので、これが無いと見ている最中に先頭へ戻ってしまう。
  // 別の大会を初めて描くときは引き継がない（前の大会の位置は無関係）。
  if (activeZoom && lastRenderArgs?.tournamentId === tournamentId) {
    savedTreeView = { tournamentId, ...activeZoom.view() };
  }
  activeZoom = null;
  const savedView = savedTreeView.tournamentId === tournamentId ? savedTreeView : null;

  lastRenderArgs = { tournamentId, containerEl };

  const bracket = state.brackets[tournamentId];
  containerEl.innerHTML = '';

  if (!bracket) {
    containerEl.innerHTML = '<p class="empty-hint">まだブラケットが生成されていません。</p>';
    return;
  }

  // 出場枠のIDはシード順（index 0 = シード1位）で並んでいるので、そこから番号を引く。
  const tournament = state.tournaments.find((t) => t.id === tournamentId);
  const seedByEntrant = new Map();
  if (tournament) tournament.entrantIds.forEach((id, i) => seedByEntrant.set(id, i + 1));
  const seedOf = (id) => (id != null && seedByEntrant.has(id) ? seedByEntrant.get(id) : null);

  // 自分の対戦は画面下端に貼り付ける（位置決めはCSS）。表の中を探させない。
  if (tournament) {
    const bar = ownMatchBar(tournament, tournamentId, bracket);
    if (bar) containerEl.appendChild(bar);
  }

  const ctx = { tournament, tournamentId, bracket, seedOf };

  const mode = effectiveViewMode();
  containerEl.appendChild(viewModeToggle(mode));

  if (mode === 'rounds') renderRoundList(ctx, containerEl);
  else renderTree(ctx, containerEl, savedView);
}

// 本来の対戦表。左から右へ、勝ち上がりの枝ごと1枚に描く。
//
// 表そのもの（.bracket）は倍率をかけられる1枚の板として作り、スクロールと
// 拡大縮小は外側の箱が受け持つ（js/bracketZoom.js）。板の中の作りは倍率と無関係
// なので、列の幅も枠の高さもどの画面でも同じ値でよい。
function renderTree(ctx, containerEl, savedView) {
  const { tournament, tournamentId, bracket, seedOf } = ctx;

  const frame = document.createElement('div');
  frame.className = 'bracket-frame';

  const stage = document.createElement('div');
  stage.className = 'bracket-stage';
  stage.tabIndex = 0;
  stage.setAttribute('role', 'region');
  stage.setAttribute('aria-label', 'トーナメント表');

  const sizer = document.createElement('div');
  sizer.className = 'bracket-sizer';

  const wrapper = document.createElement('div');
  wrapper.className = 'bracket';

  const matchElements = new Map();
  const bodyHeight = bracket.bracketSize * leafRowHeight();

  bracket.rounds.forEach((round, roundIndex) => {
    const col = document.createElement('div');
    col.className = 'round-column';

    const header = document.createElement('div');
    header.className = 'round-header';
    header.textContent = round.name;
    col.appendChild(header);

    col.appendChild(roundStatus(tournamentId, roundIndex, round));

    const body = document.createElement('div');
    body.className = 'round-body';
    body.style.height = `${bodyHeight}px`;
    body.style.gridTemplateRows = `repeat(${bracket.bracketSize}, 1fr)`;

    const roundInProgress = isRoundInProgress(tournamentId, roundIndex, round);

    // 三位決定戦は勝ち上がりの枝から外れた試合なので、この並びには混ぜない
    // （下で決勝の隣に独立した列として出す）。
    round.matches.filter((m) => !m.isThirdPlace).forEach((match, matchIndex) => {
      const { rowStart, rowSpan } = slotPlacement(roundIndex, matchIndex);
      const slot = document.createElement('div');
      slot.className = 'match-slot';
      slot.style.gridRow = `${rowStart} / span ${rowSpan}`;

      const box = renderMatchBox(
        tournament, tournamentId, roundIndex, match, seedOf, roundInProgress,
      );
      matchElements.set(match.id, box);
      slot.appendChild(box);
      body.appendChild(slot);
    });

    col.appendChild(body);
    wrapper.appendChild(col);
  });

  // 三位決定戦の列。決勝と同じ回戦（同じタイミング）で行うので、決勝の右隣に置く。
  // 準決勝から線は引かない。勝ち上がりの線と混ざると、負けた側が上がってきたように見える。
  const thirdPlace = thirdPlaceMatchOf(bracket);
  if (thirdPlace) {
    const roundIndex = bracket.totalRounds - 1;
    const col = document.createElement('div');
    col.className = 'round-column';

    const header = document.createElement('div');
    header.className = 'round-header';
    header.textContent = '3位決定戦';
    col.appendChild(header);

    // 決勝の列と高さをそろえるための空欄。開始と配信台は決勝の回戦の表示が兼ねる
    // （同じ回戦に属する試合なので、開始も一緒）。
    const spacer = document.createElement('div');
    spacer.className = 'round-controls';
    col.appendChild(spacer);

    const body = document.createElement('div');
    body.className = 'round-body';
    body.style.height = `${bodyHeight}px`;
    body.style.gridTemplateRows = `repeat(${bracket.bracketSize}, 1fr)`;

    const slot = document.createElement('div');
    slot.className = 'match-slot';
    slot.style.gridRow = `1 / span ${bracket.bracketSize}`;
    slot.appendChild(renderMatchBox(
      tournament, tournamentId, roundIndex, thirdPlace, seedOf,
      isRoundInProgress(tournamentId, roundIndex, bracket.rounds[roundIndex]),
    ));
    body.appendChild(slot);

    col.appendChild(body);
    wrapper.appendChild(col);
  }

  sizer.appendChild(wrapper);
  stage.appendChild(sizer);
  frame.appendChild(stage);
  containerEl.appendChild(frame);

  // 接続線は倍率をかける前（等倍）に描く。線の座標は getBoundingClientRect で
  // 測っていて、先に縮めると測り取る位置がその分ずれてしまう。
  // 描いた線は表の一部なので、あとは表ごと同じ倍率で縮む。
  drawConnectorLines(bracket, wrapper, matchElements);

  activeZoom = attachBracketZoom({
    stage,
    sizer,
    canvas: wrapper,
    contentW: Math.max(wrapper.scrollWidth, wrapper.offsetWidth),
    contentH: Math.max(wrapper.scrollHeight, wrapper.offsetHeight),
    savedView,
  });

  frame.appendChild(zoomControls(activeZoom));
  containerEl.appendChild(zoomHint());
}
