import {
  state, getEntrantName, getEntrantMemberNames, getEntrantMemberIds,
  entrantIdOfPlayer, roundState, isRoundStarted, isStreamedMatch,
} from './state.js';
import { roundLabel, thirdPlaceMatchOf } from './bracket.js';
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
// 表と縦に並べて、表の下に置く（重ねると対戦カードが隠れる。css の .own-match-bar）。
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
  // 三位決定戦は決勝と同じ回戦に属しているので、回戦名（決勝）ではなく試合の名前を出す
  roundChip.textContent = match.isThirdPlace ? '3位決定戦' : roundLabel(round.name);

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
  const finished = isRoundFinished(round);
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

// その回戦の対戦が全部終わったか。不戦勝（BYE）は生成時点で確定済みなので数えない。
function isRoundFinished(round) {
  return round.matches.every((m) => m.isBye || m.confirmed);
}

// 操作の説明を、開いたときだけ表の下端に数秒出す（消えるのは css のアニメーション）。
// つまめることに気づかないと、大きな表は「端まで送れない読みにくい表」のままになる。
// 出したままにはしない ── 対戦カードに重なる。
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

  renderTree({ tournament, tournamentId, bracket, seedOf }, containerEl, savedView);
}

// 本来の対戦表。左から右へ、勝ち上がりの枝ごと1枚に描く。
//
// 表そのもの（.bracket）は倍率をかけられる1枚の板として作り、スクロールと
// 拡大縮小は外側の箱が受け持つ（js/bracketZoom.js）。板の中の作りは倍率と無関係
// なので、列の幅も枠の高さもどの画面でも同じ値でよい。
function renderTree(ctx, containerEl, savedView) {
  const { tournament, tournamentId, bracket, seedOf } = ctx;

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
    header.textContent = roundLabel(round.name);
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
  containerEl.appendChild(stage);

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

  if (!savedView) containerEl.appendChild(zoomHint());
}
