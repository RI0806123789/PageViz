// Gemini API（generateContent）の呼び出し。API キーは URL に載せずヘッダーで送る。
import { API_TIMEOUT_MS, GEMINI_ENDPOINT } from "../shared/constants";
import type { ErrorCode, ExtractedPage } from "../shared/messages";
import { SYSTEM_INSTRUCTION, buildUserText } from "./prompt";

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
  error?: { message?: string };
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

function describeHttpError(status: number, apiMessage: string | undefined): string {
  if (status === 400 || status === 401 || status === 403) {
    return "API キーが無効か、このモデルを使う権限がありません。設定で API キーとモデル名を確認してください。";
  }
  if (status === 404) {
    return "指定したモデルが見つかりません。設定でモデル名を確認してください。";
  }
  if (status === 429) {
    return "API の利用上限に達しました。しばらく待ってからやり直してください。";
  }
  const detail = apiMessage ? `: ${apiMessage}` : "";
  return `Gemini API がエラーを返しました（HTTP ${status}${detail}）。`;
}

export interface GenerateOptions {
  apiKey: string;
  model: string;
  page: ExtractedPage;
  timeoutMs?: number;
}

export async function generateArtifact(options: GenerateOptions): Promise<string> {
  const { apiKey, model, page, timeoutMs = API_TIMEOUT_MS } = options;

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetch(`${GEMINI_ENDPOINT}/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
        contents: [{ role: "user", parts: [{ text: buildUserText(page) }] }],
        generationConfig: { temperature: 0.4 },
      }),
      signal: controller.signal,
    });

    const body = (await response.json().catch(() => ({}))) as GeminiResponseBody;
    if (!response.ok) {
      throw new GeminiError("API_ERROR", describeHttpError(response.status, body.error?.message));
    }
    return parseGeminiResponse(body);
  } catch (error) {
    if (error instanceof GeminiError) throw error;
    if (timedOut) {
      throw new GeminiError("TIMEOUT", "応答に時間がかかりすぎたため中断しました。");
    }
    throw new GeminiError("API_ERROR", "Gemini API に接続できませんでした。ネットワークを確認してください。");
  } finally {
    clearTimeout(timer);
  }
}
