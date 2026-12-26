// 実行ボタンの表示名。設計書では空欄だったため、仮の名称。
export const ACTION_LABEL = "ページを図解する";

// 既定の Gemini モデル。設定画面から変更できる。
export const DEFAULT_MODEL = "gemini-flash-latest";

export const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

// Gemini API の応答の待ち時間（ミリ秒）。応答は逐次に届くので、届いている間は打ち切らない。
// （以前は、全体に 60 秒の 1 本だけだった。図表を増やして出力が長くなると、届き続けていても 60 秒で打ち切られ、
//   描いていた図解まで消えた。）
// - 最初の応答（本文の最初のデータ）まで。モデルが考えている時間を含むため、長めにする。
export const API_FIRST_RESPONSE_TIMEOUT_MS = 60_000;
// - 届き始めた後、次のデータが来ない時間。これを超えたら、通信が止まったとみなす（失敗）。
export const API_IDLE_TIMEOUT_MS = 30_000;
// - 全体の上限。届き続けていても、ここで打ち切る。届いた単位があれば、そこまでを表示する（MAX_TOKENS と同じ扱い）。
export const API_TOTAL_TIMEOUT_MS = 180_000;

// Gemini の応答の、受信する大きさの上限（文字数）。生成物は約 1.5 万字（OUTPUT_BUDGET_CHARS）が目安なので、
// 通常は、届かない。異常に大きい応答（区切りが届かないまま、大きなデータが続く、など）で、サービスワーカーの
// メモリと CPU を使い切らないための、歯止め。
// - 未完結のイベント（区切りの空行が、まだ届いていない部分）の上限。超えたら、エラー。
export const API_MAX_PENDING_CHARS = 1_000_000;
// - 本文（モデルの出力）の累計の上限。超えたとき、届いた単位があれば、そこまでを表示して打ち切り（MAX_TOKENS と同じ扱い）。なければ、エラー。
export const API_MAX_RESPONSE_CHARS = 1_000_000;

// Gemini へ送る本文の最大文字数。超えた分は切り捨てる。
export const MAX_PAGE_CHARS = 60_000;

// Gemini へ送る、ページのタイトルと URL の最大文字数（src/shared/pageMeta.ts）。本文とは別に、それぞれ上限を設ける。
export const MAX_PAGE_TITLE_CHARS = 300;
export const MAX_PAGE_URL_CHARS = 2_000;

// 本文がこれより短いページは、図解する意味がないため処理しない。
export const MIN_PAGE_CHARS = 100;

// 応答が長すぎて・時間がかかりすぎて、途中で打ち切られたときに、オーバーレイが、画面の下に示す通知
// （生成物の文書の中ではなく、ページ上のオーバーレイの Shadow DOM に出す。content/overlay.ts）。
export const TRUNCATED_NOTICE_TEXT = "ここで打ち切られました（応答が長すぎるか、生成に時間がかかりすぎたため、続きは表示できません）。";

// 同意文面を変更したときに上げる。上げると再同意が必要になる。
export const CONSENT_VERSION = 2;

// AI が生成する図解の配色。基本はグレースケールで、色は、役割を固定した限定パレットの 4 色だけを使う。
//   primary（青）: 主役・基本の強調 / accent（赤）: 最重要・警告・最大値 /
//   caution（琥珀）: 注意・中間 / positive（青緑）: 良い・肯定・完了
// ライトモード・ダークモードの両方に対応するため、各モードの値を決めてプロンプトで指示する
// （モデルに色を選ばせると、ばらつくため）。色は、暗い背景でも読めるよう、モードごとに明るさを変える（色相は同じ）。
// PageViz 自身の UI はグレースケールのままで、これらの色は使わない。
// 文字・色と背景のコントラスト比は、WCAG AA の 4.5 以上に保つ（src/background/prompt.test.ts が検査する）。
export const ARTIFACT_PALETTE = {
  light: {
    bg: "#ffffff",
    surface: "#f5f5f5",
    border: "#e0e0e0",
    text: "#0a0a0a",
    muted: "#666666",
    primary: "#1d4ed8",
    accent: "#d42020",
    caution: "#b45309",
    positive: "#0f766e",
  },
  dark: {
    bg: "#0a0a0a",
    surface: "#171717",
    border: "#2e2e2e",
    text: "#fafafa",
    muted: "#a3a3a3",
    primary: "#7aa7ff",
    accent: "#f87171",
    caution: "#fbbf24",
    positive: "#2dd4bf",
  },
} as const;

// 限定パレットの色（グレースケール以外）の名前。順は、プロンプトでの説明の順。
export const ARTIFACT_COLOR_ROLES = ["primary", "accent", "caution", "positive"] as const;

// 1 画面の図解（<main class="viz-screen">）の「ひと続きの舞台」の配色（#202）。上の行（題名と主図）は、画面の端まで
// 続く青い色面に載せ、下の行のカードと地は、色面の色を薄く混ぜた色にする。ARTIFACT_PALETTE と同じ名前の変数を差し替える。
// - page: 地（bg）・カード（surface）など、色面の外の値。viz-stage は色面の色。
// - stage: 色面の上（1 つ目と 2 つ目の <section>）の値。文字は白、役割の色は明るくする。bg は、塗った図形の上の文字の色。
// - viz-node は灰色（tone なし）の箱の地、viz-tint-* は tone を重ねた箱の地。
// 混色した値は、コントラスト比を計算して検査できるように（kit.test.ts）、CSS の color-mix ではなく、計算済みの値で持つ。
export const SCREEN_PALETTE = {
  light: {
    page: {
      bg: "#e9edfb",
      surface: "#ffffff",
      border: "#c5cff4",
      text: "#0b153b",
      muted: "#364474",
      primary: "#1b3fbc",
      accent: "#a80f1a",
      caution: "#8f4300",
      positive: "#0b655e",
      "viz-stage": "#1f48d6",
      "viz-node": "#e2e7fa",
      "viz-tint-primary": "#d1d9f2",
      "viz-tint-accent": "#eecfd1",
      "viz-tint-caution": "#e9d9cc",
      "viz-tint-positive": "#cee0df",
    },
    stage: {
      bg: "#1f48d6",
      surface: "#1838a7",
      border: "#6d88e4",
      text: "#ffffff",
      muted: "#dfe6ff",
      primary: "#ffffff",
      accent: "#ffd0d0",
      caution: "#ffe08a",
      positive: "#a5f5e6",
      "viz-node": "#1838a7",
      "viz-tint-primary": "#10256f",
      "viz-tint-accent": "#10256f",
      "viz-tint-caution": "#10256f",
      "viz-tint-positive": "#10256f",
    },
  },
  dark: {
    page: {
      bg: "#0c132d",
      surface: "#142049",
      border: "#304484",
      text: "#eef2ff",
      muted: "#b4bfe2",
      primary: "#889ee3",
      accent: "#ff9a9a",
      caution: "#fbbf24",
      positive: "#5fe0cd",
      "viz-stage": "#2647b8",
      "viz-node": "#213472",
      "viz-tint-primary": "#2b3968",
      "viz-tint-accent": "#433859",
      "viz-tint-caution": "#424042",
      "viz-tint-positive": "#234663",
    },
    stage: {
      bg: "#2647b8",
      surface: "#1e3790",
      border: "#7287d1",
      text: "#ffffff",
      muted: "#dfe6ff",
      primary: "#ffffff",
      accent: "#ffd0d0",
      caution: "#ffe08a",
      positive: "#a5f5e6",
      "viz-node": "#1e3790",
      "viz-tint-primary": "#142560",
      "viz-tint-accent": "#142560",
      "viz-tint-caution": "#142560",
      "viz-tint-positive": "#142560",
    },
  },
} as const;

// 図解の寸法。プロンプト（src/background/prompt.ts）・部品集（src/viewer/kit.ts）で同じ値を使うため、ここに置く。
// - 図（SVG）の viewBox の幅。部品集の svg.viz-fig の最大幅も同じにして、大きな画面で 1:1 に表示する
//   （図の中の文字が、本文の 16px とそろう）。
export const FIGURE_WIDTH = 720;
// - 図解の本文（main）の最大幅（1 画面の図解ではない、従来の縦 1 列の表示だけ）。
export const ARTIFACT_MAX_WIDTH = 960;

// 1 画面の図解（#80）。図解の全体を、スクロールせずに、画面の縦横いっぱいに収める。
// - 基準の画面の大きさ。プロンプトでモデルに伝える（npm run measure の画面と同じ）。
export const SCREEN_WIDTH = 1280;
export const SCREEN_HEIGHT = 800;
// - 1 画面の図解の印。生成物の <main> に付けさせる。付いているときだけ、部品集が画面いっぱいの段組みにし、
//   viewer が画面に収める（付いていない従来の生成物・E2E の検証用の図解は、今までどおり縦 1 列で表示する）。
export const SCREEN_CLASS = "viz-screen";
// - 1 画面の図解の、図（SVG）の viewBox の幅。段組みの枠（1280 の画面で、3 列なら約 400px）に合わせて縮むので、
//   従来の FIGURE_WIDTH（720）より小さくし、縮めたときの図の中の文字（ラベル 15）が、小さくなりすぎないようにする。
export const SCREEN_FIGURE_WIDTH = 480;
// - 画面に収まらないときに、viewer が全体を縮める倍率の下限（本文 16px が 12px、注記が約 10px になる）。
//   これより縮めないと収まらないときは、下限で止め、はみ出した分はスクロールで見る（内容を切り捨てない）。
export const SCREEN_MIN_SCALE = 0.75;

// 結果を上から下へ塗り替える時間と、解除（下から上へ引き戻す）の時間（ミリ秒）。
// ページ上のオーバーレイ（src/content/overlay.ts）が使い、E2E（e2e/animation.mjs ほか）も同じ値を読む。
export const REVEAL_MS = 1400;
export const CONCEAL_MS = 1000;

// 切り替え・描画アニメーションの緩急（「ぬるっと始まり、ぬるっと止まる」形。弾ませない）。
// ページ上のオーバーレイ（src/content/overlay.ts）と、viewer の描画（src/viewer/draw.ts）で同じ値を使う。
// UI の CSS（src/ui/ui.css の --ease）は、TypeScript の定数を読めないので、同じ値を直書きしている
// （src/ui/theme.test.ts が、一致していることを確かめる）。
export const EASE_CURVE = "cubic-bezier(0.45, 0, 0.2, 1)";

// 描画アニメーションの時間（src/viewer/drawPlan.ts と、viewer の保険のタイマーが使う）。
// 結果は、白いキャンバスを上から下へ塗り替えた後、その中で図・表が順に描かれる。
// 描画の合図（VIEWER_PLAY）が、この時間までに届かなければ、viewer は自分で完成形を表示する
// （塗り替えの 1.4 秒 + 余裕。タブが裏にあって塗り替えが終わらない場合の保険）。
export const VIEWER_PLAY_WAIT_MS = 4_000;
// 1 つの図・表で、最後の要素が出終わるまでの上限（超える分は、要素の間隔を詰める）。
export const DRAW_UNIT_MAX_MS = 2_400;
// 描画の合図から、新しい図・表を描き始めてよい期限。超えたら、残りは即表示する。
export const DRAW_TOTAL_MAX_MS = 10_000;

// 対応するページの URL スキーム
export const SUPPORTED_URL_PATTERN = /^https?:\/\//i;
