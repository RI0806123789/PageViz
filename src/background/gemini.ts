// Gemini API（streamGenerateContent）の呼び出し。API キーは URL に載せずヘッダーで送る。
// 応答は少しずつ届く。完結した <section> の単位が出来るたびに、呼び出し側へ渡す（逐次の表示）。
import {
  API_FIRST_RESPONSE_TIMEOUT_MS,
  API_IDLE_TIMEOUT_MS,
  API_MAX_PENDING_CHARS,
  API_MAX_RESPONSE_CHARS,
  API_TOTAL_TIMEOUT_MS,
  GEMINI_ENDPOINT,
} from "../shared/constants";
import { INVALID_API_KEY_FORMAT_MESSAGE, isValidApiKeyFormat } from "../shared/apiKey";
import { createFetchGuard } from "../shared/fetchGuard";
import {
  type ApiErrorBody,
  GEMINI_MALFORMED_RESPONSE_MESSAGE,
  GEMINI_NETWORK_ERROR_MESSAGE,
  describeApiError,
  describeHttpError,
  parseApiError,
  readTextUpTo,
} from "../shared/geminiError";
import { assertNever, isRecord } from "../shared/guards";
import { JobCancelledError } from "./cancel";
import { stripCodeFence } from "./codeFence";
import type { ErrorCode, ExtractedPage } from "../shared/messages";
import { SYSTEM_INSTRUCTION, buildUserText } from "./prompt";
import { SectionSplitter } from "./sectionSplitter";
import { flushSseEvents, takeSseEvents } from "./sse";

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

interface GeminiResponseBody extends ApiErrorBody {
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
  if (blockReason) {
    throw new GeminiError("API_ERROR", `Gemini が入力を処理できませんでした（${blockReason}）。`);
  }
}

export function parseGeminiResponse(body: GeminiResponseBody): string {
  if (!isRecord(body)) {
    throw new GeminiError("API_ERROR", GEMINI_MALFORMED_RESPONSE_MESSAGE);
  }
  throwIfBlocked(body);

  const candidate = Array.isArray(body.candidates) ? body.candidates[0] : undefined;
  const finishReason = typeof candidate?.finishReason === "string" ? candidate.finishReason : undefined;
  checkAbnormalFinishReason(finishReason);

  const text = extractCandidateText(candidate?.content?.parts).trim();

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
  if (!html.includes("<")) {
    throw new GeminiError("API_ERROR", "Gemini の応答が HTML ではありませんでした。");
  }
  return html;
}

/** 応答の待ち時間（ミリ秒）。省略した値は、constants.ts の既定値を使う。 */
export interface GenerateTimeouts {
  /** 最初の応答（本文の最初のデータ）まで */
  firstResponseMs: number;
  /** 届き始めた後、次のデータが来ない時間 */
  idleMs: number;
  /** 全体の上限（届き続けていても打ち切る） */
  totalMs: number;
}

type TimeoutKind = "first" | "idle" | "total";

const seconds = (ms: number): number => Math.round(ms / 1000);

function timeoutMessage(kind: TimeoutKind, limits: GenerateTimeouts): string {
  switch (kind) {
    case "first":
      return `Gemini からの応答が ${seconds(limits.firstResponseMs)} 秒以内に始まりませんでした。時間をおいて再実行するか、別のモデルをお試しください。`;
    case "idle":
      return `Gemini の応答が ${seconds(limits.idleMs)} 秒以上止まったため中断しました。ネットワークを確認して、再実行してください。`;
    case "total":
      return `生成が ${seconds(limits.totalMs)} 秒を超えたため中断しました。ページを短くするか、より速いモデルをお試しください。`;
    default:
      return assertNever(kind, "待ち時間の種類");
  }
}

/** 受信する大きさの上限（文字数）。省略した値は、constants.ts の既定値。 */
export interface ResponseLimits {
  /** 未完結のイベント（区切りが届いていない部分）の上限 */
  pendingChars: number;
  /** 本文の累計の上限 */
  responseChars: number;
}

// 本文の累計が、上限を超えた（forEachChunk を中断するための、内部の合図。GeminiError にはしない）。
class ResponseTooLargeError extends Error {}

export interface GenerateOptions {
  apiKey: string;
  model: string;
  page: ExtractedPage;
  timeouts?: Partial<GenerateTimeouts>;
  sizeLimits?: Partial<ResponseLimits>;
  /** 利用者の「中止」で打ち切るための信号。打ち切られたら JobCancelledError を投げる。 */
  signal?: AbortSignal;
  /**
   * 完結した単位（最も外側の <section> が閉じるまで。最初の単位は、先頭の <head> などを含む）が届くたびに呼ぶ。
   * 渡さなければ、逐次にせず、完成した HTML だけを返す。ここで投げたエラーは、そのまま呼び出し元へ伝える。
   */
  onUnit?: (html: string, index: number) => void | Promise<void>;
}

/**
 * 生成の結果。streamed で見分ける。
 *  - streamed: true … 単位を 1 つ以上、onUnit に渡した（すでに表示している）。続きは tail を使う。
 *  - streamed: false … 単位を切り出せなかった（onUnit を渡さなかった・<section> がない・閉じない）。完成した HTML を一括で表示する。
 */
export type ArtifactResult =
  | {
      streamed: true;
      /** 最後の単位より後ろの残り（</main> や <script> など）。打ち切られたときは空。 */
      tail: string;
      /** 途中で打ち切られた（MAX_TOKENS、または全体の時間の上限）。届いた分までを表示できる。 */
      truncated: boolean;
    }
  | {
      streamed: false;
      /** 完成した HTML（一括の表示に使う） */
      html: string;
    };

// UTF-8 で 1 文字が取りうる最大のバイト数
const MAX_UTF8_BYTES_PER_CHAR = 4;

// 応答（SSE、または、全体を 1 つの JSON にしたもの）を、チャンクごとに handle へ渡す。
// データが届くたびに onData を呼ぶ（待ち時間の張り替えに使う）。SSE でない応答は、全体を生成し終えてから返るので、
// 読み始めに onData(true) を呼ぶ（本文の前の「最初の応答」の待ちを、ここで終える）。
async function forEachChunk(
  response: Response,
  handle: (chunk: GeminiResponseBody) => Promise<void>,
  onData: (wholeResponse?: boolean) => void,
  limits: ResponseLimits,
): Promise<void> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("text/event-stream")) {
    // SSE ではない応答。全体を JSON として読む（配列なら、チャンクの並び）。読み終わるまでは、途切れの待ちで見張る。
    // 通信中断・タイムアウトの例外は握りつぶさずそのまま呼び出し元へ伝え、不正 JSON は API_ERROR に分類する。
    // 申告された大きさが、上限を超えるときは、読み込まない。Content-Length は UTF-8 のバイト数で、
    // 上限は文字数。日本語は 1 文字が最大 4 バイトなので、文字数の上限の 4 倍で比べる。
    // Content-Length は、ないことがある（chunked・圧縮）ので、読みながらも文字数で打ち切る（#105）。
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > limits.responseChars * MAX_UTF8_BYTES_PER_CHAR) {
      throw new ResponseTooLargeError();
    }
    onData(true); // 全体を生成し終えてから返る応答なので、ここからは途切れの待ちで見張る
    const rawText = await readTextUpTo(response, limits.responseChars);
    if (rawText === null) throw new ResponseTooLargeError();
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new GeminiError("API_ERROR", GEMINI_MALFORMED_RESPONSE_MESSAGE);
    }
    // 一括の応答は、1 つのオブジェクトか、オブジェクトの配列（streamGenerateContent の非 SSE 形式）。
    if (!isRecord(parsed) && !Array.isArray(parsed)) {
      throw new GeminiError("API_ERROR", GEMINI_MALFORMED_RESPONSE_MESSAGE);
    }
    const list: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
    for (const chunk of list) {
      if (!isRecord(chunk)) {
        throw new GeminiError("API_ERROR", GEMINI_MALFORMED_RESPONSE_MESSAGE);
      }
      await handle(chunk as GeminiResponseBody);
    }
    return;
  }
  if (!response.body) return;

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  // イベントの扱いは、ここ 1 か所で決める（#95。以前は、途中では読み飛ばし、終端では失敗にしていた）。
  // 解釈できないイベントは、途中でも終端でも読み飛ばす。終端の書きかけのイベントを読み飛ばしても、そのイベントの
  // finishReason は届かないので、generateArtifact の「正常な finishReason がない」の確かめで、途切れとして扱われる。
  // JSON として妥当でも、オブジェクトでない値は、同じく読み飛ばす（#116。null は chunk.error で TypeError になった）。
  const handleEvents = async (events: string[]): Promise<void> => {
    for (const data of events) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      if (!isRecord(parsed)) continue;
      await handle(parsed as GeminiResponseBody);
    }
  };
  // 区切りの空行が届かないまま、大きなデータが続くと、毎回、全体を走査し直すことになる（二乗の時間）。上限で止める。
  const checkPendingSize = (text: string): void => {
    if (text.length > limits.pendingChars) {
      throw new GeminiError("API_ERROR", "Gemini の応答の、1 つの区切りが大きすぎるため、中断しました。別のモデルをお試しください。");
    }
  };

  let pending = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (value && value.length > 0) onData();
    pending += decoder.decode(value, { stream: !done });
    if (done) {
      checkPendingSize(pending);
      // 終端では、空行・コメント以外の書きかけの行が残り、イベントにならなければ、途中切断として扱う（sse.ts）。
      const { events, incomplete } = flushSseEvents(pending);
      if (incomplete) {
        throw new GeminiError("API_ERROR", "Gemini の応答が途中で途切れました。ネットワークを確認してください。");
      }
      await handleEvents(events);
      return;
    }

    const { events, rest } = takeSseEvents(pending);
    pending = rest;
    checkPendingSize(pending);
    await handleEvents(events);
  }
}

export async function generateArtifact(options: GenerateOptions): Promise<ArtifactResult> {
  const { apiKey, model, page, signal, onUnit } = options;
  const limits: GenerateTimeouts = {
    firstResponseMs: API_FIRST_RESPONSE_TIMEOUT_MS,
    idleMs: API_IDLE_TIMEOUT_MS,
    totalMs: API_TOTAL_TIMEOUT_MS,
    ...options.timeouts,
  };
  const sizeLimits: ResponseLimits = {
    pendingChars: API_MAX_PENDING_CHARS,
    responseChars: API_MAX_RESPONSE_CHARS,
    ...options.sizeLimits,
  };
  if (signal?.aborted) throw new JobCancelledError();
  // 全角文字や途中の空白があるキーは、ヘッダーにできず、fetch が通信する前に TypeError を投げる。
  // それを、下の catch が「ネットワークに接続できない」と取り違えないよう、送る前に確かめる（src/shared/apiKey.ts）。
  if (!isValidApiKeyFormat(apiKey)) throw new GeminiError("API_ERROR", INVALID_API_KEY_FORMAT_MESSAGE);

  // 待ち時間は 3 つ。全体の上限と、「最初の応答まで」→（データが届くたびに）「次のデータまで」に張り替える待ち。
  // 届き続けている間は、全体の上限まで打ち切らない。外からの中止の信号も、この通信の打ち切りにつながる。
  const guard = createFetchGuard<TimeoutKind>(signal);
  guard.setTimer("total", limits.totalMs);
  guard.setTimer("first", limits.firstResponseMs);
  // 「最初の応答」の待ちは、最初の本文（thought でない text）が届いたときに、途切れの待ちへ張り替える。
  // 思考パートや SSE のコメント行だけが届いている間は、まだ本文の前なので、張り替えない
  // （モデルが考える 30〜60 秒の間に、誤って途切れの待ち（短い）で打ち切らないため）。本文が届いた後は、どんなデータでも張り替える。
  let bodyStarted = false;
  const armIdle = (): void => {
    guard.clearTimer("first");
    guard.setTimer("idle", limits.idleMs);
  };
  const onData = (wholeResponse = false): void => {
    if (wholeResponse) bodyStarted = true;
    if (bodyStarted) armIdle();
  };

  const splitter = onUnit ? new SectionSplitter() : null;
  // 届いた単位を、すでに表示しているなら、そこまでを活かす結果を返す（表示していなければ null）。
  // 正常な終わり・MAX_TOKENS・本文の上限・全体の時間切れの、3 か所で使う（#121）。
  const keepStreamed = (truncated: boolean): ArtifactResult | null =>
    splitter && splitter.emitted > 0 ? { streamed: true, tail: splitter.finish(truncated), truncated } : null;
  // 単位を 1 つも切り出せていない間だけ、ためる（一括の表示への、フォールバック用）。切り出し始めたら、ためない
  // （以前は、全文を、重ねて持っていた）。受け取った本文の累計は、received で数える。
  let text = "";
  let received = 0;
  let finishReason: string | undefined;
  let unitCount = 0;
  let sinkFailure: { error: unknown } | undefined; // onUnit が投げたエラー（API のエラーと取り違えないため）

  try {
    const response = await fetch(`${GEMINI_ENDPOINT}/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
        contents: [{ role: "user", parts: [{ text: buildUserText(page) }] }],
        generationConfig: { temperature: 0.4 },
      }),
      signal: guard.signal,
    });

    if (!response.ok) {
      // 本体を読む途中の時間切れは、下の catch で TIMEOUT に分ける（describeHttpError は、打ち切りを握りつぶさない）
      const message = await describeHttpError(response, {
        secrets: [apiKey],
        maxChars: sizeLimits.responseChars,
        signal: guard.signal,
      });
      throw new GeminiError("API_ERROR", message);
    }

    await forEachChunk(response, async (chunk) => {
      // 応答の途中で返されるエラー（HTTP ステータスは 200 のまま）
      if (chunk.error) {
        const status = typeof chunk.error.code === "number" ? chunk.error.code : 500;
        throw new GeminiError("API_ERROR", describeApiError(parseApiError(status, chunk), [apiKey]));
      }
      throwIfBlocked(chunk);

      const candidate = Array.isArray(chunk.candidates) ? chunk.candidates[0] : undefined;
      if (typeof candidate?.finishReason === "string" && candidate.finishReason) {
        finishReason = candidate.finishReason;
      }
      const delta = extractCandidateText(candidate?.content?.parts);
      if (!delta) return;
      if (!bodyStarted) {
        bodyStarted = true;
        armIdle();
      }
      received += delta.length;
      if (received > sizeLimits.responseChars) throw new ResponseTooLargeError();
      if (!splitter || splitter.emitted === 0) text += delta;

      if (!splitter || !onUnit) return;
      for (const unit of splitter.push(delta)) {
        try {
          await onUnit(unit, unitCount++);
        } catch (error) {
          sinkFailure = { error };
          throw error;
        }
      }
    }, onData, sizeLimits);

    checkAbnormalFinishReason(finishReason);
    if (received > 0 && !(finishReason && (NORMAL_FINISH_REASONS.has(finishReason) || finishReason === "MAX_TOKENS"))) {
      throw new GeminiError("API_ERROR", "Gemini の応答が途中で途切れました。ネットワークを確認してください。");
    }
    const truncated = finishReason === "MAX_TOKENS";
    // 届いた分は、すでに表示している。打ち切られていても、そこまでは活かす。
    const streamed = keepStreamed(truncated);
    if (streamed) return streamed;
    // 単位を切り出せなかった（<section> がない・閉じない）。一括の表示のために、全体を検証して返す。
    const html = parseGeminiResponse({ candidates: [{ content: { parts: [{ text }] }, finishReason }] });
    return { streamed: false, html };
  } catch (error) {
    // 中止が最優先（打ち切られた通信は、タイムアウトや接続エラーに見えるため）
    if (signal?.aborted) throw new JobCancelledError();
    if (sinkFailure) throw sinkFailure.error;
    if (error instanceof ResponseTooLargeError) {
      // 本文の累計が、上限を超えた。届いた単位があれば、MAX_TOKENS と同じく「打ち切り」として、そこまでを活かす。
      const streamed = keepStreamed(true);
      if (streamed) return streamed;
      throw new GeminiError("API_ERROR", "Gemini の応答が大きすぎるため、中断しました。ページを短くするか、別のモデルをお試しください。");
    }
    if (error instanceof GeminiError) throw error;
    const { timedOut } = guard;
    if (timedOut === "total") {
      // 届き続けていたが、全体の上限に達した。届いた単位は表示済みなので、MAX_TOKENS と同じく「打ち切り」として、
      // そこまでを活かす（書きかけの残りは捨てる）。途切れ（idle）は通信の失敗なので、従来どおりエラーにする。
      const streamed = keepStreamed(true);
      if (streamed) return streamed;
    }
    if (timedOut) throw new GeminiError("TIMEOUT", timeoutMessage(timedOut, limits));
    if (received > 0) {
      throw new GeminiError("API_ERROR", "Gemini の応答が途中で途切れました。ネットワークを確認してください。");
    }
    throw new GeminiError("API_ERROR", GEMINI_NETWORK_ERROR_MESSAGE);
  } finally {
    // タイマーと購読を片付け、通信を打ち切る。読み終えていれば、何も起きない。
    // 途中で呼び出し側が失敗・中断したときは、応答の通信を開いたままにしない。
    guard.dispose();
  }
}
