// Gemini API のエラー応答を、利用者が原因を判断できる文章にする。
//
// Google のエラー応答は、HTTP ステータスのほかに、具体的な理由（error.details[].reason）を持つ。
// 例: 無効なキー → 400 + reason "API_KEY_INVALID"（400 でも、キー以外の理由もありうる）、
//     キーなし・権限なし → 403 + reason "ACCESS_DENIED"。
// ステータスだけで「キーが無効」と決めつけると、本当の原因が隠れるため、理由を見て書き分ける。
import { isRecord } from "./guards";
import { clipWithEllipsis } from "./text";

export interface ApiErrorInfo {
  status: number;
  apiStatus?: string;
  reason?: string;
  message?: string;
}

/**
 * Google のエラー応答の形。HTTP のエラー応答の本体と、ストリームの途中で返されるエラー（HTTP ステータスは 200 のまま）で共通。
 * details は想定外の形（配列でない等）がありうるので unknown とし、parseApiError が確かめて読む。
 */
export interface ApiErrorBody {
  error?: {
    code?: number;
    status?: string;
    message?: string;
    details?: unknown;
  };
}

export function parseApiError(status: number, body: unknown): ApiErrorInfo {
  // 本体は、想定外の形（オブジェクトでない・details が配列でない等）でも、解釈の部品が落ちないようにする。
  const error = isRecord(body) && isRecord(body.error) ? (body.error as ApiErrorBody["error"]) : undefined;
  // 空文字の reason は飛ばして、後続の有効な reason を優先する。
  const details: unknown[] = Array.isArray(error?.details) ? error.details : [];
  const withReason = details.find((detail): detail is { reason: string } => {
    return isRecord(detail) && typeof detail.reason === "string" && detail.reason.trim() !== "";
  });
  const apiStatus = typeof error?.status === "string" && error.status.trim() !== "" ? error.status.trim() : undefined;
  return {
    status,
    apiStatus,
    reason: withReason?.reason.trim(),
    message: typeof error?.message === "string" ? error.message : undefined,
  };
}

const MAX_DETAIL_CHARS = 160;


// これより短い値は、秘密として伏せない。テスト用のダミー（"k"・"bad" など）や、短い断片を伏せると、
// エラー文の中の、ふつうの語（"bad request" の "bad" など）を、「***」に壊してしまうため。
// 本物の API キーは、これよりずっと長い（Google の API キーは 39 文字）。
const MIN_SECRET_CHARS = 8;

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 秘密の値（API キー）が、文字列の中にあれば、「***」に置き換える。
 * - 前後の空白を除いた値で探す。URL にエンコードされた形（encodeURIComponent・encodeURI）も、探す。
 * - 大文字・小文字を区別しない。
 * - 長いものから置き換える（複数の値に、部分文字列の関係があっても、残骸が出ない）。
 * - MIN_SECRET_CHARS 未満の値は、使わない（ふつうの語を壊さないため）。
 */
export function redactSecrets(text: string, secrets: string[]): string {
  const forms = new Map<string, string>(); // 小文字 → 元の形（重複を除く）
  for (const raw of secrets) {
    const secret = typeof raw === "string" ? raw.trim() : "";
    if (secret.length < MIN_SECRET_CHARS) continue;
    forms.set(secret.toLowerCase(), secret);
    // 孤立サロゲートは両エンコーダが拒否する。生の値は必ず伏せる。
    try {
      for (const form of [encodeURIComponent(secret), encodeURI(secret)]) {
        forms.set(form.toLowerCase(), form);
      }
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
    }
  }
  let result = text;
  for (const form of [...forms.values()].sort((a, b) => b.length - a.length)) {
    result = result.replace(new RegExp(escapeRegExp(form), "gi"), "***");
  }
  return result;
}

// 詳細（HTTP ステータス・理由・Google のメッセージ）。API キーが紛れ込んでいたら、全体から伏せる
// （メッセージだけでなく、理由・ステータスにも。切り詰める前に伏せるので、切り詰めの境目で、キーの一部が残らない）。
function detailOf(info: ApiErrorInfo, secrets: string[]): string {
  const parts = [`HTTP ${info.status}`];
  if (info.reason) parts.push(redactSecrets(info.reason, secrets));
  else if (info.apiStatus) parts.push(redactSecrets(info.apiStatus, secrets));

  const message = clipWithEllipsis(redactSecrets(info.message ?? "", secrets), MAX_DETAIL_CHARS);

  return `（${parts.join(" ")}${message ? `: ${message}` : ""}）`;
}

function summaryOf(info: ApiErrorInfo): string {
  const { status, reason, message = "" } = info;

  if (reason === "API_KEY_INVALID" || /API key not valid/i.test(message)) {
    return "API キーが無効です。コピーし損ねや余計な文字の混入、キーの再発行・削除がないか確認してください。";
  }
  if (reason === "API_KEY_EXPIRED" || /API key expired/i.test(message)) {
    return "API キーの有効期限が切れています。新しいキーを発行してください。";
  }
  if (status === 401) {
    return "認証に失敗しました。API キーを確認してください。";
  }
  if (status === 403) {
    return "この API キーでは利用できません。キーの制限（HTTP リファラーやアプリケーションの制限、API の制限）、Generative Language API の有効化、モデルの利用権限（プランや地域）を確認してください。";
  }
  if (status === 404) {
    return "指定したモデルが見つかりません。設定のモデル一覧から選び直してください。";
  }
  if (status === 429) {
    return "API の利用上限に達しました。しばらく待ってからやり直してください。";
  }
  if (status === 400) {
    return "リクエストが受け付けられませんでした。モデルが、この指示の形式に対応していない可能性があります。";
  }
  if (status >= 500) {
    return "Gemini API が一時的に利用できません。しばらく待ってからやり直してください。";
  }
  return "Gemini API がエラーを返しました。";
}

/** 利用者に見せる文章。原因の要約に、技術的な詳細を添える。 */
export function describeApiError(info: ApiErrorInfo, secrets: string[] = []): string {
  return `${summaryOf(info)}${detailOf(info, secrets)}`;
}

// 通信の失敗・応答の形の誤りの文言。生成（gemini.ts）とモデルの一覧（models.ts）で共通（#94）。
export const GEMINI_NETWORK_ERROR_MESSAGE = "Gemini API に接続できませんでした。ネットワークを確認してください。";
export const GEMINI_MALFORMED_RESPONSE_MESSAGE = "Gemini API から不正な形式の応答が返されました。";

export interface HttpErrorOptions {
  /** 伏せる値（API キー） */
  secrets: string[];
  /** 本体を読む文字数の上限。超えたら、それ以上読まず、ステータスだけで書く。 */
  maxChars: number;
  /** その通信の信号。打ち切られていたら、読み込みの失敗を握りつぶさず、そのまま投げる。 */
  signal: AbortSignal;
}

/**
 * HTTP のエラー応答（response.ok が false）の本体を、上限つきで読み、利用者向けの文章にする（#94）。
 * 生成（gemini.ts）とモデルの一覧（models.ts）で共通。以前は、どちらも `response.json().catch(() => ({}))` で、
 * ① 大きさの上限なしに読み、② 読む途中の時間切れ・中止まで飲み込んで、時間切れが HTTP のエラーとして表示された。
 * 本体が読めない・JSON でない・大きすぎるときは、ステータスだけで書く。
 */
export async function describeHttpError(response: Response, options: HttpErrorOptions): Promise<string> {
  let body: unknown = {};
  try {
    const text = await readTextUpTo(response, options.maxChars);
    if (text !== null) body = JSON.parse(text);
  } catch (error) {
    // 時間切れ・中止で打ち切られた。呼び出し側が、時間切れ・中止として分類する。
    if (options.signal.aborted) throw error;
    body = {};
  }
  return describeApiError(parseApiError(response.status, body), options.secrets);
}

/**
 * 本体を、maxChars 文字まで読む。超えたら、残りを読まずに打ち切り、null を返す。
 * `response.text()` は全量をメモリに持ってから返すので、大きさの分からない本体には使わない（Content-Length は、
 * ないことがある。#105）。
 * onData: 空でないデータが届くたびに呼ぶ（待ち時間の張り替えに使う。#315）。
 */
export async function readTextUpTo(response: Response, maxChars: number, onData?: () => void): Promise<string | null> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (value && value.length > 0) onData?.();
    text += decoder.decode(value, { stream: !done });
    if (text.length > maxChars) {
      void reader.cancel().catch(() => undefined);
      return null;
    }
    if (done) return text;
  }
}
