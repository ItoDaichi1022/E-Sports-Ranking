// 画面を組み立てるときの共通処理。
// 表示に関わる小さな道具をここに集めておくことで、players.js と profile.js が
// 互いに import し合う（循環参照）のを避けている。

import { cardImageUrl } from './imageUrl.js';

export function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str ?? '';
  return div.innerHTML;
}

// href や src に入れてよいURLだけを通す。javascript: や data: を弾かないと、
// プロフィールに書かれた文字列がそのままスクリプト実行に使われてしまう。
export function safeUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') ? url.href : null;
  } catch {
    return null;
  }
}

// アイコン未設定のときに出す頭文字。
export function initialOf(name) {
  return (name ?? '').trim().charAt(0) || '?';
}

// アイコンのHTML。未設定なら頭文字の丸を返す。
// URLはDBから来るが、safeUrl を通してから src に入れる（不正な値を描画に使わない）。
export function avatarHtml(player, size = 'md') {
  const url = safeUrl(player?.avatarUrl);
  if (url) {
    return `<span class="avatar avatar-${size}"><img src="${escapeHtml(url)}" alt="" loading="lazy"></span>`;
  }
  return `<span class="avatar avatar-${size}">${escapeHtml(initialOf(player?.currentName))}</span>`;
}

// 動きを減らす設定にしている人か。CSSの動きは css/style.css の
// prefers-reduced-motion がまとめて止めるので、これを見るのはJSで動かすものだけ。
export function prefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// 読み込み中の仮置き（スケルトン）。
//
// 【なぜ「ありません」と出し分けるか】データが届く前の一覧は空っぽなので、
// そのままだと「まだ大会はありません」と書いてしまう。初めて来た人には
// それが事実に見え、0.5秒後に大会が現れても、最初の一言のほうが残る。
// 中身の形（カードが何枚か）を先に出しておけば、届いた瞬間に入れ替わるだけで
// 画面が跳ねない ── 高さも先に取るので、下にあるものが押し下げられない。
//
// 読み上げには載せない（aria-hidden）。中身の無い箱を読み上げても意味がなく、
// 器そのものに aria-busy を付けて「読み込み中」だけを伝える。
//
// chip は、題の上に状態の札が付くカード（大会）かどうか。お知らせには付かない。
export function skeletonCards(count = 3, { chip = true } = {}) {
  const list = document.createElement('div');
  list.className = 'card-grid';
  list.setAttribute('aria-busy', 'true');
  list.setAttribute('aria-label', '読み込んでいます');

  for (let i = 0; i < count; i += 1) {
    const card = document.createElement('div');
    card.className = 'card is-skeleton';
    card.setAttribute('aria-hidden', 'true');
    card.innerHTML = `
      <div class="card-body">
        ${chip ? '<span class="skeleton-line skeleton-line-chip"></span>' : ''}
        <span class="skeleton-line skeleton-line-title"></span>
        <span class="skeleton-line skeleton-line-meta"></span>
      </div>`;
    list.appendChild(card);
  }
  return list;
}

// 表の行の仮置き（選手一覧など）。列数はページごとに違うので受け取る。
export function skeletonRows(count = 6, columns = 3) {
  const frag = document.createDocumentFragment();
  for (let i = 0; i < count; i += 1) {
    const tr = document.createElement('tr');
    tr.className = 'is-skeleton';
    tr.setAttribute('aria-hidden', 'true');
    for (let c = 0; c < columns; c += 1) {
      const td = document.createElement('td');
      td.innerHTML = '<span class="skeleton-line"></span>';
      tr.appendChild(td);
    }
    frag.appendChild(tr);
  }
  return frag;
}

// 一覧に並ぶカード（大会・お知らせ）に添える画像。無ければ null を返す。
//
// 【代わりの絵や頭文字で枠を埋めないこと】画像の無い大会のほうが多いので、
// 灰色の枠ばかりが並んで、肝心の大会名と日時が隅に追いやられる。
export function cardThumb(imageUrl) {
  // 出る大きさは小さいので、原本ではなく見合う大きさで配ってもらう
  // （js/imageUrl.js）。一覧には何枚も並ぶので、ここが一番効く。
  const url = safeUrl(cardImageUrl(imageUrl));
  if (!url) return null;

  const el = document.createElement('div');
  el.className = 'card-thumb';
  el.innerHTML = `<img src="${escapeHtml(url)}" alt="" loading="lazy">`;
  return el;
}

// アップロード前に画像を縮小する。
//
// スマートフォンの写真は数千ピクセル・数MBあるが、この画面で使うのはせいぜい
// 数百ピクセル。そのまま保存すると保管容量と通信量を無駄に食うので、表示に
// 必要な大きさまで落としてから送る（無料枠を長持ちさせるための要）。
//
// 触らずにそのまま返す場合:
//   * アニメーションGIF … canvasに描くと1コマ目だけになってしまう
//   * 画像として読めなかった … 判断はStorage側の検査に任せる
//   * 変換しても小さくならなかった … 元より悪くしない
export async function downscaleImage(file, maxDimension) {
  if (!file?.type?.startsWith('image/') || file.type === 'image/gif') return file;
  if (typeof createImageBitmap !== 'function') return file;

  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file;
  }

  try {
    // 長辺を maxDimension に収める。元から小さければ拡大はしない。
    const longest = Math.max(bitmap.width, bitmap.height);
    const scale = Math.min(1, maxDimension / longest);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);

    // WebPを使うのは、JPEGと違って透過を保てるため（アイコンのPNGが黒く潰れない）。
    const blob = await new Promise((resolve) => {
      canvas.toBlob(resolve, 'image/webp', 0.85);
    });

    if (!blob || blob.size >= file.size) return file;

    const name = `${file.name.replace(/\.[^.]+$/, '')}.webp`;
    return new File([blob], name, { type: 'image/webp' });
  } catch {
    return file;
  } finally {
    bitmap.close?.();
  }
}

// 大会・お知らせの画像アップロード用ピッカー。HTML側に用意した
// ファイル入力・プレビュー用img・「画像を外す」ボタンを配線する。
// 大会作成／編集／お知らせの3フォームで同じ配線を使い回すためのもの。
//
// setCurrent(url) で既存の画像URLをセットし直す（編集フォームを開くたびに呼ぶ）。
// get() は保存時に呼び、{ file, remove, currentUrl } を返す:
//   file       … 新しく選ばれた画像（未選択ならnull）
//   remove     … 「外す」が押されたか
//   currentUrl … 元の画像URL（据え置きの判定に使う）
export function setupImagePicker({ fileInput, preview, removeBtn }) {
  let currentUrl = '';
  let file = null;
  let remove = false;
  // 選択中ファイルのプレビューURL。作り直すたびに前のものを解放する。
  let objectUrl = null;

  function releaseObjectUrl() {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
  }

  function render() {
    releaseObjectUrl();
    let shown = null;
    if (file) {
      objectUrl = URL.createObjectURL(file);
      shown = objectUrl;
    } else if (!remove) {
      shown = safeUrl(currentUrl);
    }

    if (shown) {
      preview.src = shown;
      preview.hidden = false;
    } else {
      preview.removeAttribute('src');
      preview.hidden = true;
    }
    if (removeBtn) removeBtn.hidden = !(file || (currentUrl && !remove));
  }

  fileInput.addEventListener('change', () => {
    const picked = fileInput.files?.[0];
    if (!picked) return;
    file = picked;
    remove = false;
    render();
  });

  if (removeBtn) {
    removeBtn.addEventListener('click', () => {
      file = null;
      remove = true;
      fileInput.value = '';
      render();
    });
  }

  return {
    setCurrent(url) {
      currentUrl = url || '';
      file = null;
      remove = false;
      fileInput.value = '';
      render();
    },
    get() {
      return { file, remove, currentUrl };
    },
  };
}

// 検索欄の共通の受け皿。
//
// 画面に4つある選手の検索欄（選手検索・運営の参加者選び・相方選び・運営の指名）は、
// どれも手元の配列を絞るのをやめてDBに問い合わせる形になった。通信が挟まると、
// 手元で絞っていたころには無かった2つの問題が出る。
//
// 【1. 打鍵ごとに投げない】input イベントは1文字ごとに来る。「たろう」と打てば
// 3回。そのまま投げると、要らない問い合わせが2回走る。入力が止まってから投げる。
//
// 【2. 古い応答に上書きさせない】通信の戻る順番は投げた順とは限らない。
// 「た」の結果が「たろう」の結果より後に返ると、画面には「た」の結果が残る
// ── 打ち終えたのに絞り込まれていない、という形で出る。要求に番号を振り、
// 最後の要求以外は捨てる。
//
//   search(query) -> Promise<結果>   実際に問い合わせる関数
//   onStart(query)                  投げる直前（「検索中...」を出す）
//   onResult(結果, query)           最新の応答が返ったとき
//   onEmpty()                       検索欄が空になったとき（問い合わせない）
//   onError(err)                    最新の要求が失敗したとき
//
// 戻り値は「問い合わせを予約する関数」。入力のたびに呼ぶ。
export function createSearchRunner({
  delay = 250,
  search,
  onStart = () => {},
  onResult = () => {},
  onEmpty = () => {},
  onError = () => {},
}) {
  let timer = null;
  let latest = 0;

  return function requestSearch(query) {
    clearTimeout(timer);
    // 番号は空欄のときも進める。そうしないと、打ってすぐ消した場合に、
    // 飛んでいった問い合わせの結果が空の画面へ後から流れ込む。
    const id = ++latest;

    if (!String(query ?? '').trim()) {
      onEmpty();
      return;
    }

    onStart(query);
    timer = setTimeout(async () => {
      try {
        const result = await search(query);
        if (id !== latest) return;   // 追い越された
        onResult(result, query);
      } catch (err) {
        if (id !== latest) return;
        onError(err);
      }
    }, delay);
  };
}

// ---------------------------------------------------------------------------
// 大会の開催日時
// ---------------------------------------------------------------------------
//
// tournaments.date は timestamptz（supabase/migration-026.sql で date から変えた）。
// 開始時刻まで持つようになったので、生の値をそのまま画面に出すことはできない
// ── ISO文字列（2026-08-15T11:00:00+00:00）が並んでしまう。
//
// 【見る人の地域時刻で出す】締切（js/entries.js）もこの関数で出すので、基準がずれない。
// サーバー側（worker/index.js → js/seo.js）だけは日本時間で固定する ── あちらは
// UTCで動くので、見る人の時刻に合わせようがない。
const WHEN_FORMAT = {
  year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short',
  hour: '2-digit', minute: '2-digit',
};

// 「2026/8/15(金) 20:00」。未設定と壊れた値はどちらも空文字にして、
// 呼ぶ側では「開催日未定」などの言葉に置き換えてもらう。
export function tournamentWhenText(iso) {
  if (!iso) return '';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return at.toLocaleString('ja-JP', WHEN_FORMAT);
}

// 日付だけの 'YYYY-MM-DD'。ランキングの集計期間で絞るときに使う（js/ranking.js）。
//
// 【ISO文字列の頭を切り出さないこと】あれはUTCなので、日本時間の朝9時より前に
// 開いた大会は前日の日付になる。日をまたぐ側にいる大会が、集計期間から
// 抜け落ちたり紛れ込んだりする。必ず地域時刻に直してから組み立てる。
export function tournamentDayKey(iso) {
  if (!iso) return '';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}
