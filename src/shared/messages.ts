// ポップアップ / サービスワーカー / コンテンツスクリプト間のメッセージ定義。
import { isRecord } from "./guards";

// エラーコードの唯一の定義。型（ErrorCode）も、保存した状態の検証（parseJobState）も、ここから導く。
// コードを足すときは、この配列だけを直す（検証の一覧が別にあって、足し忘れて、保存した状態が「待機」に
// 消されることがない）。意味は、各コードの後ろの注釈。
export const ERROR_CODES = [
  "NO_CONSENT", // 同意が未取得（ポップアップが同意画面を出す）
  "NO_API_KEY", // API キー未設定（ポップアップが設定画面へ誘導する）
  "STORAGE_ACCESS_FAILED", // storage のアクセス制限に失敗、または API 非対応（注入・生成を行わない）
  "UNSUPPORTED_PAGE", // chrome:// など拡張機能が動作しないページ
  "EMPTY_PAGE", // 本文がほとんどない
  "EXTRACT_FAILED",
  "API_ERROR",
  "TIMEOUT",
  "RENDER_FAILED",
  "UNKNOWN",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

// 生成中の段階（進む順）。ポップアップの円形プログレスバーが、この段階をもとに進み具合を示す。
export const LOADING_STAGES = ["prepare", "extract", "generate", "render"] as const;
export type LoadingStage = (typeof LOADING_STAGES)[number];

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && (ERROR_CODES as readonly string[]).includes(value);
}

export function isLoadingStage(value: unknown): value is LoadingStage {
  return typeof value === "string" && (LOADING_STAGES as readonly string[]).includes(value);
}

export type JobState =
  | { status: "idle" }
  // startedAt: 処理全体の開始時刻 / stageStartedAt: 現在の段階の開始時刻（ともに Date.now()）
  | { status: "loading"; stage: LoadingStage; startedAt: number; stageStartedAt: number }
  // streamId は完了後の閉鎖通知の照合にも使う。旧版の保存状態には存在しない。
  | { status: "done"; streamId?: string }
  | { status: "error"; code: ErrorCode; message: string };

// streamId は、サービスワーカーが作る短い文字列（<tabId>-<UUID>。jobs.ts の createStreamId）。異常に長いものは受け付けない。
// メッセージの検証（messageGuard.ts）と、ストレージから読む処理状態（parseJobState）の、両方がこれを使う（#121）。
export const MAX_STREAM_ID_CHARS = 200;

/** 空でなく、MAX_STREAM_ID_CHARS 文字以内の文字列。 */
export const isStreamId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= MAX_STREAM_ID_CHARS;

// 「待機」の状態の唯一の作り方（#96）。呼び出し側が受け取って変更しても、ほかに影響しないよう、毎回新しい値を作る。
export const idleState = (): JobState => ({ status: "idle" });

/**
 * ストレージ・メッセージの応答など、境界から届いた値を、処理状態として読む。形が正しくなければ null。
 * 余計なプロパティは捨てて、JobState の形だけの、新しい値を返す。
 */
export function parseJobState(value: unknown): JobState | null {
  if (!isRecord(value)) return null;
  switch (value.status) {
    case "idle":
      return idleState();
    case "done":
      return { status: "done", ...(isStreamId(value.streamId) ? { streamId: value.streamId } : {}) };
    case "loading": {
      const { stage, startedAt, stageStartedAt } = value;
      if (!isLoadingStage(stage)) return null;
      if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) return null;
      if (typeof stageStartedAt !== "number" || !Number.isFinite(stageStartedAt)) return null;
      return { status: "loading", stage, startedAt, stageStartedAt };
    }
    case "error":
      return isErrorCode(value.code) && typeof value.message === "string"
        ? { status: "error", code: value.code, message: value.message }
        : null;
    default:
      return null;
  }
}

// 生成中の状態を作る。段階が進むときは、全体の開始時刻を引き継ぐ。
// 最初の段階（startedAt を省く）では、全体の開始と段階の開始が同じ時刻になるよう、時刻を 1 回だけ読む。
// now は、段階の開始時刻。サービスワーカーは、注入した時計（deps.now）を渡す（#120。テストで時刻を固定できる）。
export function loadingState(stage: LoadingStage, startedAt?: number, now: number = Date.now()): JobState {
  return { status: "loading", stage, startedAt: startedAt ?? now, stageStartedAt: now };
}

// ポップアップ → サービスワーカー
export type BackgroundRequest =
  | { type: "START"; tabId: number }
  | { type: "RESTORE"; tabId: number }
  | { type: "CANCEL"; tabId: number } // 生成中の「中止」
  | { type: "GET_STATE"; tabId: number };

// メッセージの type の一覧（型の union と、ずれていないことを、コンパイル時に確かめる）。
// 一覧の不足は下の AssertNever が、余分な名前（別の通信方向の名前を含む）は satisfies が、型検査で検出する（#308）。
// 設計図（PageViz-flow.drawio）に、すべてのメッセージが書かれているかを、scripts/drawio.test.mjs が、この一覧で確かめる。
type AssertNever<T extends never> = T;
export const BACKGROUND_REQUEST_TYPES = ["START", "RESTORE", "CANCEL", "GET_STATE"] as const satisfies readonly BackgroundRequest["type"][];
export type BackgroundRequestTypesComplete = AssertNever<Exclude<BackgroundRequest["type"], (typeof BACKGROUND_REQUEST_TYPES)[number]>>;

// コンテンツスクリプト → サービスワーカー
export type ContentEvent = { type: "OVERLAY_CLOSED"; streamId?: string };
export const CONTENT_EVENT_TYPES = ["OVERLAY_CLOSED"] as const satisfies readonly ContentEvent["type"][];
export type ContentEventTypesComplete = AssertNever<Exclude<ContentEvent["type"], (typeof CONTENT_EVENT_TYPES)[number]>>;

// サービスワーカー → コンテンツスクリプト
// 表示は 2 通り。
//  - RENDER: 完成した HTML を 1 回で表示する（一括。逐次に向かない応答のフォールバック）
//  - RENDER_START → RENDER_CHUNK（0 回以上）→ RENDER_END: 生成の途中から、完結した単位で表示する（逐次）
//    streamId は、1 回の処理ごとの識別子。古い処理の遅れたメッセージが、新しい処理の表示を壊さないよう、
//    コンテンツスクリプトは、現在の表示の streamId と違うものを無視する。
export type ContentRequest =
  | { type: "EXTRACT" }
  // 生存確認。応答があれば、注入したときの文書がまだ生きている（同一文書内の移動で、読み込み直していない）。
  | { type: "PING" }
  | { type: "RENDER"; html: string; streamId?: string }
  | { type: "RENDER_START"; streamId: string; html: string } // 先頭から最初の <section> の終わりまで
  | { type: "RENDER_CHUNK"; streamId: string; html: string } // 完結した <section> 1 つ分（直前までの続き）
  | { type: "RENDER_END"; streamId: string; html: string; truncated: boolean } // 残り。truncated: 途中で打ち切られた
  | { type: "RESTORE"; streamId?: string; immediate?: boolean }; // streamId つきは、その表示のときだけ取り除く
export const CONTENT_REQUEST_TYPES = ["EXTRACT", "PING", "RENDER", "RENDER_START", "RENDER_CHUNK", "RENDER_END", "RESTORE"] as const satisfies readonly ContentRequest["type"][];
export type ContentRequestTypesComplete = AssertNever<Exclude<ContentRequest["type"], (typeof CONTENT_REQUEST_TYPES)[number]>>;

export interface ExtractedPage {
  title: string;
  url: string;
  text: string;
  truncated: boolean;
}

// コンテンツスクリプトの応答は、3 通り（ワイヤ上の形は、従来と同じ）。
/** EXTRACT の成功。本文がある。 */
export interface ExtractResponse {
  ok: true;
  page: ExtractedPage;
}
/**
 * 表示・解除の成功（RENDER* / RESTORE）。
 * closed: 逐次の表示が、すでに取り除かれている（利用者が閉じた・別の処理に置き換わった）。続きは送らない。
 */
export interface AckResponse {
  ok: true;
  closed?: boolean;
}
export interface FailureResponse {
  ok: false;
  message: string;
}
export type ContentResponse = ExtractResponse | AckResponse | FailureResponse;

export function isExtractResponse(response: ContentResponse): response is ExtractResponse {
  return response.ok && "page" in response && isRecord(response.page);
}

// コンテンツスクリプト ⇔ サンドボックス表示ページ（viewer）
//
// 接続（ホストページに見られない・割り込まれないための手順）:
//   1. コンテンツスクリプトが、使い捨てのトークンを作り、viewer の URL のフラグメント（#トークン）に入れて、iframe を作る。
//      iframe は、ホストページの closed Shadow DOM の中にある。ホストページは、フラグメントを読めない
//      （iframe 要素に触れず、window.frames にも現れない。生成物が top.postMessage すると、event.source で
//      WindowProxy は得られるが、cross-origin の location は読めない。#113）。
//   2. iframe の load の後、コンテンツスクリプトが VIEWER_INIT（{ token }）と MessagePort を、1 回だけ送る。
//      viewer は、送信元が親で、token が自分の URL のフラグメントと一致し、ポートが添えられているときだけ、受け付ける。
//      トークンを知らないホストページが、同じ window.postMessage で割り込んでも、無視される。
//      トークンが防ぐのは、「iframe を作っていない者」の割り込みだけ（#85）。shell.html・viewer.html は、静的な URL で、
//      すべてのページに公開している（web_accessible_resources）ので、どのサイトも、自分で決めたトークンをフラグメントに
//      入れて、自分で埋め込み、同じトークンで VIEWER_INIT を送れば、viewer を動かせる（VIEWER_RENDER を送り、
//      VIEWER_OPEN_LINK を受け取れる）。sandbox の中なので、拡張機能の権限は得られず、サイトは、自分のページに
//      もともと何でも描けるので、影響は小さいとして、受け入れている。トークンを「第三者からの保護」に使わないこと。
//   3. 以後は、すべて、このポートの上でやりとりする（ホストページの window には、何も出ない）。
//      viewer が、ポートの上で VIEWER_READY を返して、接続の完了を伝える。
// 表示:
//   VIEWER_RENDER（親 → viewer。{ html, animate }）→ VIEWER_PLAY（親 → viewer）。
//   animate が true のとき、viewer は図表を描画前の状態（隠した状態）にして待ち、
//   上から下への塗り替えが終わった合図（VIEWER_PLAY）で、図表を描いていく。
// リンク:
//   viewer は、生成物の中でのページの移動（location・meta refresh・popup）を、すべて取り消す。利用者が、リンクを
//   自分で押したとき（isTrusted なクリック）だけ、VIEWER_OPEN_LINK（viewer → 親）で URL を伝え、親が、新しいタブで開く。
export const VIEWER_INIT = "PAGEVIZ_VIEWER_INIT";
export const VIEWER_OPEN_LINK = "PAGEVIZ_VIEWER_OPEN_LINK";
export const VIEWER_READY = "PAGEVIZ_VIEWER_READY";
export const VIEWER_RENDER = "PAGEVIZ_VIEWER_RENDER";
export const VIEWER_PLAY = "PAGEVIZ_VIEWER_PLAY";
// 逐次の表示。VIEWER_STREAM_START（{ html, animate }。文書を開いて書き始める）→ VIEWER_STREAM_CHUNK（{ html }）→
// VIEWER_STREAM_END（{ html }。書き終えて、文書を閉じる）。続きは、書きかけの文書に追記する
// （document.write）ので、開いたままの <main> などの入れ物の中に、後の単位が入る。
// 途中で打ち切られたことの通知は、viewer には送らない。生成物の文書の中に出すと、生成物の CSS・スクリプトで、
// 隠したり消したりできるため。親（オーバーレイの Shadow DOM。content/overlay.ts）が、自分の画面に出す。
export const VIEWER_STREAM_START = "PAGEVIZ_VIEWER_STREAM_START";
export const VIEWER_STREAM_CHUNK = "PAGEVIZ_VIEWER_STREAM_CHUNK";
export const VIEWER_STREAM_END = "PAGEVIZ_VIEWER_STREAM_END";

/** viewer → 親（コンテンツスクリプトのいるページ）。表示の準備ができた。 */
export interface ViewerReadyMessage {
  type: typeof VIEWER_READY;
}

/** 親 → viewer。viewer が受け付けるメッセージのすべて。 */
export type ViewerMessage =
  | { type: typeof VIEWER_RENDER; html: string; animate: boolean }
  | { type: typeof VIEWER_PLAY }
  | { type: typeof VIEWER_STREAM_START; html: string; animate: boolean }
  | { type: typeof VIEWER_STREAM_CHUNK; html: string }
  | { type: typeof VIEWER_STREAM_END; html: string };

// 生成物の実行前に保存し、メッセージ自身のフィールドだけを読む。
const hasOwn = Object.hasOwn;

export function isViewerReady(data: unknown): data is ViewerReadyMessage {
  return isRecord(data) && hasOwn(data, "type") && data.type === VIEWER_READY;
}

// トークンの長さの範囲。コンテンツスクリプト（viewerChannel.ts の createToken）は、getRandomValues で 32 文字の 16 進数を作る。
const MIN_TOKEN_CHARS = 16;
const MAX_TOKEN_CHARS = 128;

/** 親 → viewer の、接続の合図（1 回だけ。MessagePort を添える）。 */
export interface ViewerInitMessage {
  type: typeof VIEWER_INIT;
  token: string;
}

export function parseViewerInit(data: unknown): ViewerInitMessage | null {
  if (!isRecord(data) || !hasOwn(data, "type") || !hasOwn(data, "token")) return null;
  const { type, token } = data;
  if (type !== VIEWER_INIT || typeof token !== "string") return null;
  return token.length >= MIN_TOKEN_CHARS && token.length <= MAX_TOKEN_CHARS ? { type, token } : null;
}

/**
 * 接続の合図（VIEWER_INIT）を確かめ、受け付けるならポートを返す（#97）。殻（shell）と viewer で共通。
 * 送信元が expected.source（親）で、トークンが expected.token と一致し、ポートが添えられているときだけ。
 * expected.token が空（URL にトークンがない）なら、受け付けない。1 回だけ受け付けるかどうかは、呼び出し側が決める。
 */
export function acceptViewerInit(event: MessageEvent, expected: { token: string; source: unknown }): MessagePort | null {
  if (event.source !== expected.source) return null;
  const init = parseViewerInit(event.data);
  const [port] = event.ports;
  if (!init || !port || expected.token === "" || init.token !== expected.token) return null;
  return port;
}

/** 親に伝えるリンクの URL の、最大の長さ。 */
export const MAX_LINK_CHARS = 2048;

/** viewer → 親。利用者が、生成物の中のリンクを押した。url は、http か https の、絶対 URL だけ。 */
export interface ViewerOpenLinkMessage {
  type: typeof VIEWER_OPEN_LINK;
  url: string;
}

/**
 * リンクの URL を、開いてよい形（http・https の絶対 URL、2048 文字以内）に整える。
 * javascript:・data:・chrome-extension:・相対 URL（viewer の中では、拡張機能の URL に解決される）は、null。
 */
export function parseViewerOpenLink(data: unknown): ViewerOpenLinkMessage | null {
  if (!isRecord(data) || !hasOwn(data, "type") || !hasOwn(data, "url")) return null;
  const { type, url } = data;
  if (type !== VIEWER_OPEN_LINK || typeof url !== "string" || url.length === 0 || url.length > MAX_LINK_CHARS) return null;
  try {
    const parsed = new URL(url);
    if (parsed.href.length > MAX_LINK_CHARS) return null;
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? { type, url: parsed.href } : null;
  } catch {
    return null;
  }
}

/**
 * postMessage で届いた値を、viewer が受け付ける形に整える。想定外の形（型の違う html など）は null。
 * animate は、真偽値の true のときだけ true とみなす。
 */
export function parseViewerMessage(data: unknown): ViewerMessage | null {
  if (!isRecord(data) || !hasOwn(data, "type")) return null;
  const { type } = data;
  if (type === VIEWER_PLAY) return { type };
  if (!hasOwn(data, "html")) return null;
  const { html } = data;
  if (typeof html !== "string") return null;
  switch (type) {
    case VIEWER_RENDER:
    case VIEWER_STREAM_START:
      return { type, html, animate: hasOwn(data, "animate") && data.animate === true };
    case VIEWER_STREAM_CHUNK:
    case VIEWER_STREAM_END:
      return { type, html };
    default:
      return null;
  }
}

