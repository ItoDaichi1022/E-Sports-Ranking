// ログイン状態と、それに紐づく選手行の管理。
//
// このアプリでは「選手 = ユーザーアカウント」。ログインすると players から
// user_id = 自分のアカウント の行を引き当て、それがその人の選手プロフィールになる。
// 行がまだ無い＝初回ログインなので、呼び出し側がオンボーディングフォームを出す。

import { supabase, redirectUrl } from './supabaseClient.js';
import { state } from './state.js';

export const auth = {
  user: null,        // Supabaseのアカウント（未ログインなら null）
  player: null,      // 自分の選手行（未登録なら null）
  ready: false,      // 最初のセッション確認が終わったか
};

export function isLoggedIn() {
  return Boolean(auth.user);
}

// 選手行がまだ無いログイン済みユーザー＝新規登録の途中。
export function needsOnboarding() {
  return Boolean(auth.user) && !auth.player;
}

// 権限は3段。役割が違うので、判定も分けてある。
//
//   owner   サイトの持ち主。1人だけ。ランキングの集計・公開と順位発表の画面を握る
//   admin   サイト全体の運営。すべての大会を触れる
//   player  一般の選手。大会は誰でも作れて、作った大会（と運営に指名された大会）を触れる
//
// 「この操作をしてよいか」を聞くときは、まず canManageTournament を疑うこと。
// 大会にぶら下がる操作（対戦表・回戦の開始・結果の確定・チャットの削除）は
// すべて大会ごとの判定で、サイト全体の運営かどうかを聞く場面ではない。
// DB側も同じ形で、is_admin() / is_owner() / is_tournament_admin() が対応する。

export function isOwner() {
  return auth.player?.role === 'owner';
}

export function isAdmin() {
  return auth.player?.role === 'admin' || auth.player?.role === 'owner';
}

// この大会を管理できるか。サイト全体の運営か、その大会の運営に入っているか。
//
// 画面での出し分けは押せないボタンを見せないための便宜で、防御ではない
// （実際の判定はDBの is_tournament_admin が持つ）。
export function canManageTournament(tournamentId) {
  if (isAdmin()) return true;
  if (!auth.player || !tournamentId) return false;
  return state.tournamentOrganizers.some(
    (o) => o.tournamentId === tournamentId && o.playerId === auth.player.id,
  );
}

// 表示用の呼び名。選手登録前はアカウントのメールアドレスで代用する。
export function accountLabel() {
  if (auth.player) return auth.player.currentName;
  return auth.user?.email ?? auth.user?.user_metadata?.name ?? 'ログイン中';
}

// 自分の選手行から読む列。
// 【select('*') にしないこと】players.discord_id は非公開で読む権限が無く、
// 全列を頼むとリクエストごと権限エラー（42501）になる。
const OWN_PLAYER_COLUMNS =
  'id, user_id, display_name, past_names, game_account_id, bio, avatar_url, main_characters, '
  + 'sns_x, sns_twitch, sns_youtube, role';

function fetchOwnPlayer() {
  return supabase
    .from('players')
    .select(OWN_PLAYER_COLUMNS)
    .eq('user_id', auth.user.id)
    .maybeSingle();
}

// Discordのボットが先に登録した選手がいれば、このアカウントにつなぐ。
// 照合するIDはDB側がログインの記録から取る（supabase/schema.sql の claim_discord_player）。
//
// 失敗しても止めない。選手登録の画面へ進むだけで、同じ人が二重に登録されることは
// DBの重複不可の制約が防いでいる。
async function claimDiscordPlayer() {
  const { data, error } = await supabase.rpc('claim_discord_player');
  if (error) console.warn('[auth] Discordの選手との照合に失敗', error);
  return Boolean(data);
}

// 自分の選手行を取り込む。行が無いのは「まだ登録していない」という正常な状態なので、
// エラーにせず null を入れる（maybeSingle が 0件を許容する）。
async function refreshOwnPlayer() {
  if (!auth.user) {
    auth.player = null;
    return;
  }
  let { data, error } = await fetchOwnPlayer();
  if (!error && !data && await claimDiscordPlayer()) {
    ({ data, error } = await fetchOwnPlayer());
  }

  if (error) throw new Error(`アカウント情報の取得に失敗しました: ${error.message}`);

  auth.player = data
    ? {
        id: data.id,
        userId: data.user_id,
        currentName: data.display_name,
        pastNames: data.past_names ?? [],
        gameAccountId: data.game_account_id ?? '',
        bio: data.bio ?? '',
        avatarUrl: data.avatar_url ?? '',
        mainCharacters: data.main_characters ?? [],
        snsX: data.sns_x ?? '',
        snsTwitch: data.sns_twitch ?? '',
        snsYoutube: data.sns_youtube ?? '',
        // ここは自分の1行だけなので、自己紹介とSNSまで取っている（OWN_PLAYER_COLUMNS）。
        // state.players の行は自己紹介とSNSを持っていない（js/db.js の
        // PLAYER_LIST_COLUMNS）ため、保存の前に db.savePlayer がこの印を見る。
        detailLoaded: true,
        role: data.role ?? 'player',
      }
    : null;
}

// ログイン状態が変わるたびに呼ばれるコールバック。
let onChange = () => {};

// アプリ起動時に一度だけ呼ぶ。既存セッションの復元と、以後の変化の監視を始める。
export async function initAuth(handler) {
  onChange = handler ?? (() => {});

  // セッションの読み直しが失敗するのは、保存してある更新トークンがもう通らないとき
  // （アカウントが消された・失効した）。放っておくと「ログイン中の表示のまま何もできない」
  // 状態になるので、その場で捨てて未ログインとして始める。
  // 消してからでないと、次に開いたときも同じところで詰まる。
  const { data, error } = await supabase.auth.getSession();
  if (error) {
    console.warn('[auth] 保存されていたセッションが使えないので破棄します', error);
    clearStoredSession();
    auth.user = null;
  } else {
    auth.user = data.session?.user ?? null;
  }
  await refreshOwnPlayer();
  auth.ready = true;

  // OAuthから戻ってきた直後や、トークン更新・ログアウトのたびに発火する。
  //
  // 重要: このコールバックの中で supabase を await してはいけない。
  // supabase-jsはNavigator LockManagerの排他ロックを保持したままこのコールバックを
  // await で待つ。そのためコールバック内で supabase.from(...) や getSession を呼ぶと、
  // それらが同じロックを取り直そうとして「ロックを持っている処理（＝このコールバック）の
  // 完了」を待つ循環になり、デッドロックする。ロックは解放されないまま残るので、
  // 以後の保存・ログアウト等がすべて無反応で固まり、再読み込みするまで直らない。
  // → auth.user の更新だけ同期で行い、DB取得と再描画は setTimeout でロックの外へ逃がす。
  supabase.auth.onAuthStateChange((event, session) => {
    const nextUser = session?.user ?? null;
    const changed = nextUser?.id !== auth.user?.id;
    auth.user = nextUser;

    // TOKEN_REFRESHED では同じユーザーのままなので選手行を引き直す必要はない
    if (changed || event === 'SIGNED_IN' || event === 'SIGNED_OUT') {
      setTimeout(async () => {
        try {
          await refreshOwnPlayer();
        } catch (err) {
          console.error('[auth] 選手行の取得に失敗', err);
          auth.player = null;
        }
        onChange();
      }, 0);
    }
  });

  onChange();
}

// 選手登録やプロフィール編集のあと、手元の auth.player を最新にする。
export async function reloadOwnPlayer() {
  await refreshOwnPlayer();
  onChange();
}

// ---- ログイン手段 ----

// 認可画面へ渡す追加パラメータ（プロバイダごと）。
//
// Googleは一度ログインした端末だと、次からアカウント選択を挟まずに前回の
// アカウントで自動的に入ってしまう。複数のGoogleアカウントを使い分けられるよう、
// 毎回アカウント選択画面を出させる。
// prompt=consent ではなく select_account を使うのは、権限の再承認まで
// 毎回求めると余計な手間になるため（選び直したいだけなのでこちらで足りる）。
//
// Discordは既定で認可画面が出て、そこからアカウントを切り替えられるので指定しない。
const OAUTH_QUERY_PARAMS = {
  google: { prompt: 'select_account' },
};

// Google / Discord。認可画面へ遷移し、戻ってきたときにセッションが確立される。
export async function signInWithProvider(provider) {
  const { error } = await supabase.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: redirectUrl(),
      // 未指定のプロバイダでは undefined になり、URLには何も足されない
      queryParams: OAUTH_QUERY_PARAMS[provider],
    },
  });
  if (error) throw new Error(`ログインに失敗しました: ${error.message}`);
}

// 端末に保存されたセッションを、ライブラリを通さずに直接消す。
//
// supabase-js は localStorage の `sb-<プロジェクトref>-auth-token` に入れている。
// 鍵の名前を組み立てずに前方一致で消すのは、プロジェクトを移したときや
// ライブラリが鍵の付け方を変えたときに取りこぼさないため。
function clearStoredSession() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('sb-')) localStorage.removeItem(key);
    }
  } catch {
    // プライベートモードなどで localStorage に触れないことがある。
    // その場合はそもそもセッションが保存されていないので、消すものが無い。
  }
}

// ログアウト。
//
// 【必ず端末から消えること】supabase-js の signOut() は、まず保存中のセッションを
// 読み直そうとする。アカウントがサーバー側から消えている・更新トークンが失効している
// といった場合、この読み直しに失敗した時点でエラーを返して**保存を消さずに**戻る。
// その状態のブラウザは「ログイン中の表示のまま、押しても二度とログアウトできない」
// ところで固まる（DBの中身を消したあとに実際に起きた）。
// そこで、ライブラリが失敗したときは自分で消してから終わる。サーバー側の後始末は
// できなくても、この端末が解放されることのほうが大事。
export async function signOut() {
  let failure = null;
  try {
    const { error } = await supabase.auth.signOut();
    if (error) failure = error;
  } catch (err) {
    failure = err;
  }

  if (!failure) return;

  clearStoredSession();
  auth.user = null;
  auth.player = null;

  // 手で消した場合 onAuthStateChange は飛ばない。ライブラリ内の状態も
  // 残ったままなので、再読み込みして作り直す（呼び出し側の再描画では足りない）。
  location.reload();
}
