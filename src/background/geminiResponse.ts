// Gemini API の応答（JSON）の検証と読み取り。通信・待ち時間・表示には触れない純粋な処理（#262。通信は gemini.ts、
// SSE のイベントへの切り分けは sse.ts）。
import {
  type ApiErrorBody,
  GEMINI_MALFORMED_RESPONSE_MESSAGE,
  describeApiError,
  parseApiError,
} from "../shared/geminiError";
import { isRecord } from "../shared/guards";
import type { ErrorCode } from "../shared/messages";
import { stripCodeFence } from "./codeFence";

/** 届き始めた応答が、最後まで届かなかったときの文言（終わりの確認と、通信の失敗とで共通）。 */
export const GEMINI_INTERRUPTED_MESSAGE = "Gemini の応答が途中で途切れました。ネットワークを確認してください。";

export class GeminiError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "GeminiError";
    this.code = code;
  }
}

interface GeminiPart {
  text?: string;
  thought?: boolean;
}

export interface GeminiResponseBody extends ApiErrorBody {
  candidates?: {
    content?: { parts?: GeminiPart[] };
    finishReason?: string;
  }[];
  promptFeedback?: { blockReason?: string };
}

// 正常終了とみなす finishReason。これ以外（SAFETY・RECITATION・PROHIBITED_CONTENT・SPII 等）は中断エラーとする。
const NORMAL_FINISH_REASONS = new Set(["STOP", "FINISH_REASON_UNSPECIFIED"]);

// parts 配列から思考パート（thought: true）を除いて本文テキストを取り出す。想定外の形でも落ちない。
function extractCandidateText(parts: unknown): string {
  if (!Array.isArray(parts)) return "";
  return parts
    .filter(
      (part): part is GeminiPart => isRecord(part) && part.thought !== true,
    )
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("");
}

function checkAbnormalFinishReason(finishReason: string | undefined): void {
  if (!finishReason || NORMAL_FINISH_REASONS.has(finishReason) || finishReason === "MAX_TOKENS") return;
  throw new GeminiError("API_ERROR", `Gemini の出力が途中で中断されました（${finishReason}）。`);
}

// 入力がブロックされていたら投げる（一括・逐次の応答で共通）。
function throwIfBlocked(body: GeminiResponseBody): void {
  const blockReason = body.promptFeedback?.blockReason;
  if (typeof blockReason === "string" && blockReason !== "" && blockReason !== "BLOCK_REASON_UNSPECIFIED") {
    throw new GeminiError("API_ERROR", `Gemini が入力を処理できませんでした（${blockReason}）。`);
  }
}

// HTML の応答とみなすのは、先頭がタグで始まる・閉じタグのない要素（br・hr・img）がある・同じ名前の開始タグと
// 終了タグがそろう、のいずれか（#326。以前は「<」があるだけで HTML とし、「A < B」の平文がそのまま表示された）。
// 長い入力でも固まらないように、正規表現の繰り返しは「<」をまたがない（#87）。
function looksLikeHtml(text: string): boolean {
  if (/^<(?:!|[a-z][a-z0-9-]*(?=[\s/>]))/i.test(text) || /<(?:br|hr|img)(?=[\s/>])/i.test(text)) return true;
  const opened = new Set<string>();
  for (const [, slash, name] of text.matchAll(/<(\/?)([a-z][a-z0-9-]*)(?=[\s/>])/gi)) {
    const tag = name!.toLowerCase();
    if (!slash) opened.add(tag);
    else if (opened.has(tag)) return true;
  }
  return false;
}

export function parseGeminiResponse(body: GeminiResponseBody): string {
  if (!isRecord(body)) {
    throw new GeminiError("API_ERROR", GEMINI_MALFORMED_RESPONSE_MESSAGE);
  }
  throwIfBlocked(body);

  const candidate = Array.isArray(body.candidates) ? body.candidates[0] : undefined;
  const finishReason = typeof candidate?.finishReason === "string" ? candidate.finishReason : undefined;
  return toBulkHtml(extractCandidateText(candidate?.content?.parts), finishReason);
}

/**
 * 抽出済みの本文（思考パートを除く）と終了理由から、一括の表示に使う HTML を返す。異常な終了理由・空の本文・
 * 打ち切り・HTML でない本文は GeminiError。応答 1 つを読む parseGeminiResponse と、チャンクの本文をつないだ
 * generateArtifact の、両方が使う（#329）。
 */
export function toBulkHtml(rawText: string, finishReason: string | undefined): string {
  checkAbnormalFinishReason(finishReason);

  const text = rawText.trim();

  if (!text) {
    const reason = finishReason ? `（${finishReason}）` : "";
    throw new GeminiError("API_ERROR", `Gemini から結果を受け取れませんでした${reason}。`);
  }
  if (finishReason === "MAX_TOKENS") {
    throw new GeminiError(
      "API_ERROR",
      "結果が長すぎて途中で打ち切られました。ページを短くするか、別のモデルをお試しください。",
    );
  }

  const html = stripCodeFence(text);
  if (!looksLikeHtml(html)) {
    throw new GeminiError("API_ERROR", "Gemini の応答が HTML ではありませんでした。");
  }
  return html;
}

/** 応答の本体（SSE でないもの）を読む。1 つのオブジェクトか、その配列（streamGenerateContent の非 SSE 形式）。 */
export function parseWholeBody(rawText: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new GeminiError("API_ERROR", GEMINI_MALFORMED_RESPONSE_MESSAGE);
  }
  if (Array.isArray(parsed)) return parsed;
  if (isRecord(parsed)) return [parsed];
  throw new GeminiError("API_ERROR", GEMINI_MALFORMED_RESPONSE_MESSAGE);
}

/** parseWholeBody の要素を、チャンクとして確かめる。オブジェクトでなければ、不正な形式のエラー。 */
export function requireChunk(value: unknown): GeminiResponseBody {
  if (!isRecord(value)) throw new GeminiError("API_ERROR", GEMINI_MALFORMED_RESPONSE_MESSAGE);
  return value as GeminiResponseBody;
}

/**
 * SSE のイベントの data を、チャンクとして読む。解釈できなければ null（呼び出し側は、途中でも終端でも読み飛ばす。
 * #95。以前は、途中では読み飛ばし、終端では失敗にしていた）。終端の書きかけのイベントを読み飛ばしても、そのイベントの
 * finishReason は届かないので、checkFinished の「正常な finishReason がない」の確かめで、途切れとして扱われる。
 * JSON として妥当でも、オブジェクトでない値は、同じく null（#116。null は chunk.error で TypeError になった）。
 */
export function parseEventChunk(data: string): GeminiResponseBody | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  return isRecord(parsed) ? (parsed as GeminiResponseBody) : null;
}

export interface ChunkContent {
  /** 本文の差分（思考パートを除く）。なければ空文字 */
  delta: string;
  /** このチャンクが持つ finishReason（空文字・文字列以外は undefined） */
  finishReason: string | undefined;
}

/** 逐次の応答の 1 チャンクを読む。エラー・入力のブロック・異常終了は本文を渡す前に GeminiError にする。 */
export function readChunk(chunk: GeminiResponseBody, secrets: string[]): ChunkContent {
  // 応答の途中で返されるエラー（HTTP ステータスは 200 のまま）
  if (chunk.error) {
    const { code } = chunk.error;
    const status = typeof code === "number" && Number.isInteger(code) && code >= 100 && code <= 599 ? code : 500;
    throw new GeminiError("API_ERROR", describeApiError(parseApiError(status, chunk), secrets));
  }
  throwIfBlocked(chunk);

  const candidate = Array.isArray(chunk.candidates) ? chunk.candidates[0] : undefined;
  const finishReason = typeof candidate?.finishReason === "string" && candidate.finishReason ? candidate.finishReason : undefined;
  checkAbnormalFinishReason(finishReason);
  return {
    delta: extractCandidateText(candidate?.content?.parts),
    finishReason,
  };
}

/**
 * 応答を読み終えたときの確かめ。異常な finishReason と、本文が届いたのに finishReason がない（途中で切れた）応答は、
 * GeminiError にする。本文が 1 文字もない応答は、ここでは通す（一括の検証の toBulkHtml が扱う）。
 */
export function checkFinished(finishReason: string | undefined, hasText: boolean): void {
  checkAbnormalFinishReason(finishReason);
  // 上を通った finishReason は、「ない」か、正常な終わり・MAX_TOKENS のどれか。
  if (hasText && !finishReason) throw new GeminiError("API_ERROR", GEMINI_INTERRUPTED_MESSAGE);
}
