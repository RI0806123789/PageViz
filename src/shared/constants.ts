// 実行ボタンの表示名。設計書では空欄だったため、仮の名称。
export const ACTION_LABEL = "ページを図解する";

// 既定の Gemini モデル。設定画面から変更できる。
export const DEFAULT_MODEL = "gemini-flash-latest";

export const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

// Gemini API 呼び出しのタイムアウト（ミリ秒）。性能目標は約10秒だが、
// 長文では超えうるため、失敗とみなすまでの上限は余裕を持たせる。
export const API_TIMEOUT_MS = 60_000;

// 「処理中」のまま、これだけ時間が経った状態は、止まったものとみなして無視する。
// （API のタイムアウト + 抽出・表示の余裕。サービスワーカーが途中で止まった場合の保険）
export const STALE_JOB_MS = API_TIMEOUT_MS + 60_000;

// Gemini へ送る本文の最大文字数。超えた分は切り捨てる。
export const MAX_PAGE_CHARS = 60_000;

// 本文がこれより短いページは、図解する意味がないため処理しない。
export const MIN_PAGE_CHARS = 100;

// 同意文面を変更したときに上げる。上げると再同意が必要になる。
export const CONSENT_VERSION = 1;

// AI が生成する図解の配色。基本はグレースケールで、強調する所にだけ赤 1 色（accent）を使う。
// ライトモード・ダークモードの両方に対応するため、各モードの値を決めてプロンプトで指示する
// （モデルに色を選ばせると、ばらつくため）。赤は、暗い背景でも読めるよう、モードごとに明るさを変える。
// PageViz 自身の UI はグレースケールのままで、この赤は使わない。
// 文字・強調色と背景のコントラスト比は、WCAG AA の 4.5 以上に保つ（src/background/prompt.test.ts が検査する）。
export const ARTIFACT_PALETTE = {
  light: { bg: "#ffffff", surface: "#f5f5f5", border: "#e0e0e0", text: "#0a0a0a", muted: "#666666", accent: "#d42020" },
  dark: { bg: "#0a0a0a", surface: "#171717", border: "#2e2e2e", text: "#fafafa", muted: "#a3a3a3", accent: "#f87171" },
} as const;

// 描画アニメーションの時間（src/viewer/drawPlan.ts と、viewer の保険のタイマーが使う）。
// 結果は、白いキャンバスを上から下へ塗り替えた後、その中で図・表が順に描かれる。
// 描画の合図（VIEWER_PLAY）が、この時間までに届かなければ、viewer は自分で完成形を表示する
// （塗り替えの 1.4 秒 + 余裕。タブが裏にあって塗り替えが終わらない場合の保険）。
export const VIEWER_PLAY_WAIT_MS = 4_000;
// 1 つの図・表で、最後の要素が出終わるまでの上限（超える分は、要素の間隔を詰める）。
export const DRAW_UNIT_MAX_MS = 2_400;
// 描画の合図から、新しい図・表を描き始めてよい期限。超えたら、残りは即表示する。
export const DRAW_TOTAL_MAX_MS = 10_000;

// 拡張機能が動作しないページ（URL スキームと Chrome ウェブストア）
export const SUPPORTED_URL_PATTERN = /^https?:\/\//i;
export const BLOCKED_URL_PATTERNS: RegExp[] = [
  /^https:\/\/chromewebstore\.google\.com\//i,
  /^https:\/\/chrome\.google\.com\/webstore/i,
];
