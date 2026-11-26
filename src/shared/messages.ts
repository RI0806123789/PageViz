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
export type ContentEvent = { type: "OVERLAY_CLOSED" };

// サービスワーカー → コンテンツスクリプト
export type ContentRequest =
  | { type: "EXTRACT" }
  | { type: "RENDER"; html: string }
  | { type: "RESTORE" };

export interface ExtractedPage {
  title: string;
  url: string;
  text: string;
  truncated: boolean;
}

export type ContentResponse =
  | { ok: true; page?: ExtractedPage }
  | { ok: false; message: string };

// コンテンツスクリプト ⇔ サンドボックス表示ページ（viewer）
// VIEWER_READY（viewer → 親）→ VIEWER_RENDER（親 → viewer。{ html, animate }）→ VIEWER_PLAY（親 → viewer）。
// animate が true のとき、viewer は図表を描画前の状態（隠した状態）にして待ち、
// 上から下への塗り替えが終わった合図（VIEWER_PLAY）で、図表を描いていく。
export const VIEWER_READY = "PAGEVIZ_VIEWER_READY";
export const VIEWER_RENDER = "PAGEVIZ_VIEWER_RENDER";
export const VIEWER_PLAY = "PAGEVIZ_VIEWER_PLAY";

export const jobStorageKey = (tabId: number): string => `job:${tabId}`;
