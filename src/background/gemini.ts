// Gemini API（streamGenerateContent）の呼び出し。API キーは URL に載せずヘッダーで送る。
// 応答は少しずつ届く。完結した <section> の単位が出来るたびに、呼び出し側へ渡す（逐次の表示）。
import {
  API_FIRST_RESPONSE_TIMEOUT_MS,
  API_IDLE_TIMEOUT_MS,
  API_TOTAL_TIMEOUT_MS,
  GEMINI_ENDPOINT,
} from "../shared/constants";
import { describeApiError, parseApiError } from "../shared/geminiError";
import { JobCancelledError } from "./cancel";
import type { ErrorCode, ExtractedPage } from "../shared/messages";
import { SYSTEM_INSTRUCTION, buildUserText } from "./prompt";
import { SectionSplitter } from "./sectionSplitter";
import { takeSseEvents } from "./sse";

export class GeminiError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "GeminiError";
    this.code = code;
  }
}

interface GeminiResponseBody {
  candidates?: {
    content?: { parts?: { text?: string }[] };
    finishReason?: string;
  }[];
  promptFeedback?: { blockReason?: string };
  error?: { code?: number; message?: string; status?: string; details?: unknown };
}

// モデルがコードフェンスで囲って返した場合に、中身の HTML だけ取り出す。
export function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```\s*$/.exec(trimmed);
  return (fenced?.[1] ?? trimmed).trim();
}

export function parseGeminiResponse(body: GeminiResponseBody): string {
  const blockReason = body.promptFeedback?.blockReason;
  if (blockReason) {
    throw new GeminiError("API_ERROR", `Gemini が入力を処理できませんでした（${blockReason}）。`);
  }

  const candidate = body.candidates?.[0];
  const text = candidate?.content?.parts
    ?.map((part) => part.text ?? "")
    .join("")
    .trim();

  if (!text) {
    const reason = candidate?.finishReason ? `（${candidate.finishReason}）` : "";
    throw new GeminiError("API_ERROR", `Gemini から結果を受け取れませんでした${reason}。`);
  }
  if (candidate?.finishReason === "MAX_TOKENS") {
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
  }
}

export interface GenerateOptions {
  apiKey: string;
  model: string;
  page: ExtractedPage;
  timeouts?: Partial<GenerateTimeouts>;
  /** 利用者の「中止」で打ち切るための信号。打ち切られたら JobCancelledError を投げる。 */
  signal?: AbortSignal;
  /**
   * 完結した単位（最も外側の <section> が閉じるまで。最初の単位は、先頭の <head> などを含む）が届くたびに呼ぶ。
   * 渡さなければ、逐次にせず、完成した HTML だけを返す。ここで投げたエラーは、そのまま呼び出し元へ伝える。
   */
  onUnit?: (html: string, index: number) => void | Promise<void>;
}

export interface ArtifactResult {
  /** 単位を 1 つ以上、onUnit に渡した。true のとき html は空で、続きは tail を使う。 */
  streamed: boolean;
  /** streamed のとき: 最後の単位より後ろの残り（</main> や <script> など）。打ち切られたときは空。 */
  tail: string;
  /** streamed のとき: 途中で打ち切られた（MAX_TOKENS、または全体の時間の上限）。届いた分までを表示できる。 */
  truncated: boolean;
  /** streamed でないとき: 完成した HTML（一括の表示に使う） */
  html: string;
}

// 応答（SSE、または、全体を 1 つの JSON にしたもの）を、チャンクごとに handle へ渡す。
// データが届くたびに onData を呼ぶ（待ち時間の張り替えに使う）。
async function forEachChunk(
  response: Response,
  handle: (chunk: GeminiResponseBody) => Promise<void>,
  onData: () => void,
): Promise<void> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) {
    // SSE ではない応答。全体を JSON として読む（配列なら、チャンクの並び）。読み終わるまでは、途切れの待ちで見張る。
    onData();
    const parsed = (await response.json().catch(() => ({}))) as GeminiResponseBody | GeminiResponseBody[];
    for (const chunk of Array.isArray(parsed) ? parsed : [parsed]) await handle(chunk);
    return;
  }
  if (!response.body) return;

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (value && value.length > 0) onData();
    pending += decoder.decode(value, { stream: !done });
    // 終わりでは、区切りのない最後のイベントも、完結したものとして扱う。
    const { events, rest } = takeSseEvents(done ? `${pending}\n\n` : pending);
    pending = rest;
    for (const data of events) {
      let chunk: GeminiResponseBody;
      try {
        chunk = JSON.parse(data) as GeminiResponseBody;
      } catch {
        continue; // 解釈できないイベントは、読み飛ばす
      }
      await handle(chunk);
    }
    if (done) return;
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
  if (signal?.aborted) throw new JobCancelledError();

  // 待ち時間は 3 つ。全体の上限と、「最初の応答まで」→（データが届くたびに）「次のデータまで」に張り替える待ち。
  // 届き続けている間は、全体の上限まで打ち切らない。
  const controller = new AbortController();
  let timedOut: TimeoutKind | null = null;
  const expire = (kind: TimeoutKind) => (): void => {
    timedOut ??= kind;
    controller.abort();
  };
  const totalTimer = setTimeout(expire("total"), limits.totalMs);
  let waitTimer = setTimeout(expire("first"), limits.firstResponseMs);
  const onData = (): void => {
    clearTimeout(waitTimer);
    waitTimer = setTimeout(expire("idle"), limits.idleMs);
  };
  // 外からの中止の信号を、この通信の打ち切りにつなぐ。
  const onCancel = (): void => controller.abort();
  signal?.addEventListener("abort", onCancel, { once: true });

  const splitter = onUnit ? new SectionSplitter() : null;
  let text = "";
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
      signal: controller.signal,
    });

    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as GeminiResponseBody;
      throw new GeminiError("API_ERROR", describeApiError(parseApiError(response.status, body), [apiKey]));
    }

    await forEachChunk(response, async (chunk) => {
      // 応答の途中で返されるエラー（HTTP ステータスは 200 のまま）
      if (chunk.error) {
        const status = typeof chunk.error.code === "number" ? chunk.error.code : 500;
        throw new GeminiError("API_ERROR", describeApiError(parseApiError(status, chunk), [apiKey]));
      }
      const blockReason = chunk.promptFeedback?.blockReason;
      if (blockReason) {
        throw new GeminiError("API_ERROR", `Gemini が入力を処理できませんでした（${blockReason}）。`);
      }

      const candidate = chunk.candidates?.[0];
      if (candidate?.finishReason) finishReason = candidate.finishReason;
      const delta = candidate?.content?.parts?.map((part) => part.text ?? "").join("") ?? "";
      if (!delta) return;
      text += delta;

      if (!splitter || !onUnit) return;
      for (const unit of splitter.push(delta)) {
        try {
          await onUnit(unit, unitCount++);
        } catch (error) {
          sinkFailure = { error };
          throw error;
        }
      }
    }, onData);

    const truncated = finishReason === "MAX_TOKENS";
    if (splitter && splitter.emitted > 0) {
      // 届いた分は、すでに表示している。打ち切られていても、そこまでは活かす。
      return { streamed: true, tail: splitter.finish(truncated), truncated, html: "" };
    }
    // 単位を切り出せなかった（<section> がない・閉じない）。一括の表示のために、全体を検証して返す。
    const html = parseGeminiResponse({ candidates: [{ content: { parts: [{ text }] }, finishReason }] });
    return { streamed: false, tail: "", truncated: false, html };
  } catch (error) {
    // 中止が最優先（打ち切られた通信は、タイムアウトや接続エラーに見えるため）
    if (signal?.aborted) throw new JobCancelledError();
    if (sinkFailure) throw sinkFailure.error;
    if (error instanceof GeminiError) throw error;
    if (timedOut === "total" && splitter && splitter.emitted > 0) {
      // 届き続けていたが、全体の上限に達した。届いた単位は表示済みなので、MAX_TOKENS と同じく「打ち切り」として、
      // そこまでを活かす（書きかけの残りは捨てる）。途切れ（idle）は通信の失敗なので、従来どおりエラーにする。
      return { streamed: true, tail: splitter.finish(true), truncated: true, html: "" };
    }
    if (timedOut) throw new GeminiError("TIMEOUT", timeoutMessage(timedOut, limits));
    if (text) {
      throw new GeminiError("API_ERROR", "Gemini の応答が途中で途切れました。ネットワークを確認してください。");
    }
    throw new GeminiError("API_ERROR", "Gemini API に接続できませんでした。ネットワークを確認してください。");
  } finally {
    clearTimeout(totalTimer);
    clearTimeout(waitTimer);
    signal?.removeEventListener("abort", onCancel);
    // 読み終えていれば、何も起きない。途中で呼び出し側が失敗・中断したときは、応答の通信を開いたままにしない。
    controller.abort();
  }
}
