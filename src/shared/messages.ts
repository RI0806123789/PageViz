// ポップアップ / サービスワーカー / コンテンツスクリプト間のメッセージ定義。

export type ErrorCode =
  | "NO_CONSENT" // 同意が未取得（ポップアップが同意画面を出す）
  | "NO_API_KEY" // API キー未設定（ポップアップが設定画面へ誘導する）
  | "UNSUPPORTED_PAGE" // chrome:// など拡張機能が動作しないページ
  | "EMPTY_PAGE" // 本文がほとんどない
  | "EXTRACT_FAILED"
  | "API_ERROR"
  | "TIMEOUT"
  | "RENDER_FAILED"
  | "UNKNOWN";

// 生成中の段階。ポップアップの円形プログレスバーが、この段階をもとに進み具合を示す。
export type LoadingStage = "prepare" | "extract" | "generate" | "render";

export type JobState =
  | { status: "idle" }
  // startedAt: 処理全体の開始時刻 / stageStartedAt: 現在の段階の開始時刻（ともに Date.now()）
  | { status: "loading"; stage: LoadingStage; startedAt: number; stageStartedAt: number }
  | { status: "done" }
  | { status: "error"; code: ErrorCode; message: string };

// 生成中の状態を作る。段階が進むときは、全体の開始時刻を引き継ぐ。
export function loadingState(stage: LoadingStage, startedAt: number = Date.now()): JobState {
  return { status: "loading", stage, startedAt, stageStartedAt: Date.now() };
}

// ポップアップ → サービスワーカー
export type BackgroundRequest =
  | { type: "START"; tabId: number }
  | { type: "RESTORE"; tabId: number }
  | { type: "CANCEL"; tabId: number } // 生成中の「中止」
  | { type: "GET_STATE"; tabId: number };

// コンテンツスクリプト → サービスワーカー
export type ContentEvent = { type: "OVERLAY_CLOSED"; streamId?: string };

// サービスワーカー → コンテンツスクリプト
// 表示は 2 通り。
//  - RENDER: 完成した HTML を 1 回で表示する（一括。逐次に向かない応答のフォールバック）
//  - RENDER_START → RENDER_CHUNK（0 回以上）→ RENDER_END: 生成の途中から、完結した単位で表示する（逐次）
//    streamId は、1 回の処理ごとの識別子。古い処理の遅れたメッセージが、新しい処理の表示を壊さないよう、
//    コンテンツスクリプトは、現在の表示の streamId と違うものを無視する。
export type ContentRequest =
  | { type: "EXTRACT" }
  | { type: "RENDER"; html: string; streamId?: string }
  | { type: "RENDER_START"; streamId: string; html: string } // 先頭から最初の <section> の終わりまで
  | { type: "RENDER_CHUNK"; streamId: string; html: string } // 完結した <section> 1 つ分（直前までの続き）
  | { type: "RENDER_END"; streamId: string; html: string; truncated: boolean } // 残り。truncated: 途中で打ち切られた
  | { type: "RESTORE"; streamId?: string; immediate?: boolean }; // streamId つきは、その表示のときだけ取り除く

export interface ExtractedPage {
  title: string;
  url: string;
  text: string;
  truncated: boolean;
}

// closed: 逐次の表示が、すでに取り除かれている（利用者が閉じた・別の処理に置き換わった）。続きは送らない。
export type ContentResponse =
  | { ok: true; page?: ExtractedPage; closed?: boolean }
  | { ok: false; message: string };

// コンテンツスクリプト ⇔ サンドボックス表示ページ（viewer）
// VIEWER_READY（viewer → 親）→ VIEWER_RENDER（親 → viewer。{ html, animate }）→ VIEWER_PLAY（親 → viewer）。
// animate が true のとき、viewer は図表を描画前の状態（隠した状態）にして待ち、
// 上から下への塗り替えが終わった合図（VIEWER_PLAY）で、図表を描いていく。
export const VIEWER_READY = "PAGEVIZ_VIEWER_READY";
export const VIEWER_RENDER = "PAGEVIZ_VIEWER_RENDER";
export const VIEWER_PLAY = "PAGEVIZ_VIEWER_PLAY";
// 逐次の表示。VIEWER_STREAM_START（{ html, animate }。文書を開いて書き始める）→ VIEWER_STREAM_CHUNK（{ html }）→
// VIEWER_STREAM_END（{ html, truncated }。書き終えて、文書を閉じる）。続きは、書きかけの文書に追記する
// （document.write）ので、開いたままの <main> などの入れ物の中に、後の単位が入る。
export const VIEWER_STREAM_START = "PAGEVIZ_VIEWER_STREAM_START";
export const VIEWER_STREAM_CHUNK = "PAGEVIZ_VIEWER_STREAM_CHUNK";
export const VIEWER_STREAM_END = "PAGEVIZ_VIEWER_STREAM_END";

export const jobStorageKey = (tabId: number): string => `job:${tabId}`;
