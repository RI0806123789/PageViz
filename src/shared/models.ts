// 使えるモデルの一覧（Gemini API の models.list）。
// API キーを認証した結果として一覧を取得し、設定画面のプルダウンに出す。
// モデル名の打ち間違い（例: 「gemini-」の付け忘れ）を防ぎ、保存済みのモデルが
// このキーで使えるかも確認できる。
import { INVALID_API_KEY_FORMAT_MESSAGE, normalizeApiKey } from "./apiKey";
import { API_MAX_RESPONSE_CHARS, GEMINI_ENDPOINT } from "./constants";
import { createFetchGuard } from "./fetchGuard";
import { isRecord } from "./guards";
import {
  GEMINI_MALFORMED_RESPONSE_MESSAGE,
  GEMINI_NETWORK_ERROR_MESSAGE,
  describeHttpError,
  readTextUpTo,
} from "./geminiError";

export interface ModelInfo {
  /** generateContent に渡すモデル名（"models/" は付かない） */
  id: string;
  /** プルダウンに出す表示名 */
  label: string;
}

interface RawModel {
  name?: string;
  displayName?: string;
  supportedGenerationMethods?: string[];
}

export class ModelListError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelListError";
  }
}

// 図解の生成（テキストを返す generateContent）に向かないモデルを除く。
// API の応答には「出力の種類」の情報がないため、名前で判断する（完全ではない）。
// 単語の途中（delivery の live 等）に誤一致しないよう、区切り（先頭・末尾・ハイフン・ドット）単位で判定する（#270）。
const NOT_FOR_TEXT =
  /(?:^|[-.])(?:tts|image|live|audio|embedding|aqa|imagen|veo|lyria|robotics|computer-use|deep-research|antigravity)(?:$|[-.\d])/i;

// 並び順: 別名（-latest: 自動で最新に切り替わる）→ 安定版 → プレビュー・実験版。
// それぞれの中では、新しい版が上（数字を数として比べる）。
// NOT_FOR_TEXT と同じく、単語の途中（express 等）に誤一致しないよう、区切り単位で判定する。
const PREVIEW_SEGMENT = /(?:^|[-.])(?:preview|exp|experimental)(?:$|[-.\d])/i;

function groupRank(id: string): number {
  if (id.endsWith("-latest")) return 0;
  if (PREVIEW_SEGMENT.test(id)) return 2;
  return 1;
}

// モデル名の数字を数として比べる比較器。比較のたびに localeCompare へ言語と指定を渡すと遅いので、1 つを使い回す（#307）。
const ID_COLLATOR = new Intl.Collator("en", { numeric: true });

export function sortModels(models: ModelInfo[]): ModelInfo[] {
  return [...models].sort((a, b) => {
    const byGroup = groupRank(a.id) - groupRank(b.id);
    if (byGroup !== 0) return byGroup;
    return ID_COLLATOR.compare(b.id, a.id);
  });
}

/** models.list の応答を、図解の生成に使えるモデルだけに整える。 */
export function normalizeModels(raw: RawModel[]): ModelInfo[] {
  const seen = new Set<string>();
  const models: ModelInfo[] = [];

  for (const model of raw) {
    if (!isRecord(model)) continue;
    const id = typeof model.name === "string" ? model.name.replace(/^models\//, "") : "";
    if (!id || seen.has(id)) continue;
    if (!id.startsWith("gemini")) continue;
    if (NOT_FOR_TEXT.test(id)) continue;
    if (!Array.isArray(model.supportedGenerationMethods) || !model.supportedGenerationMethods.includes("generateContent")) {
      continue;
    }

    seen.add(id);
    // 表示名が ID と同じなら、重複して見えないよう ID だけにする。
    const name = typeof model.displayName === "string" ? model.displayName.trim() : "";
    models.push({ id, label: name && name !== id ? `${name}（${id}）` : id });
  }
  return sortModels(models);
}

/**
 * 一覧から、選んでおくモデルを決める。
 * 希望のモデルがあればそれ。なければ、安定版の「flash」で最も新しいもの、
 * それもなければ「flash-lite」、最後に先頭。
 */
export function pickDefaultModel(models: ModelInfo[], preferred?: string): string | null {
  if (preferred && models.some((model) => model.id === preferred)) return preferred;
  const stable = models.filter((model) => groupRank(model.id) === 1);
  const flash = stable.find((model) => model.id.endsWith("-flash"));
  const flashLite = stable.find((model) => model.id.endsWith("-flash-lite"));
  return (flash ?? flashLite ?? models[0])?.id ?? null;
}

const MAX_PAGES = 5;
const REQUEST_TIMEOUT_MS = 15_000;

export interface ListModelsOptions {
  signal?: AbortSignal;
}

/** 認証（API キーの確認）を兼ねて、使えるモデルの一覧を取得する。 */
export async function listModels(apiKey: string, options?: ListModelsOptions): Promise<ModelInfo[]> {
  const key = normalizeApiKey(apiKey);
  // 全角文字や途中の空白があると、fetch が通信する前に TypeError を投げるため、事前に弾く（src/shared/apiKey.ts）。
  if (key === null) {
    throw new ModelListError(INVALID_API_KEY_FORMAT_MESSAGE);
  }
  if (options?.signal?.aborted) {
    throw new DOMException("aborted", "AbortError");
  }

  const raw: RawModel[] = [];
  const seenTokens = new Set<string>();
  let pageToken: string | undefined;

  for (let page = 0; page < MAX_PAGES; page++) {
    const query = `pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
    const guard = createFetchGuard<"request">(options?.signal);
    guard.setTimer("request", REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(`${GEMINI_ENDPOINT}?${query}`, {
        headers: { "x-goog-api-key": key },
        signal: guard.signal,
      });

      if (!response.ok) {
        // 本体を読む途中の時間切れ・中止は、下の catch で分ける（describeHttpError は、打ち切りを握りつぶさない）
        const message = await describeHttpError(response, {
          secrets: [apiKey, key],
          maxChars: API_MAX_RESPONSE_CHARS,
          signal: guard.signal,
        });
        throw new ModelListError(message);
      }

      // 本体を読む途中の時間切れ・中止は、下の catch で分ける
      const text = await readTextUpTo(response, API_MAX_RESPONSE_CHARS);
      if (text === null) throw new ModelListError("モデル一覧の応答が大きすぎるため、中断しました。");
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new ModelListError(GEMINI_MALFORMED_RESPONSE_MESSAGE);
      }
      if (!isRecord(parsed)) {
        throw new ModelListError(GEMINI_MALFORMED_RESPONSE_MESSAGE);
      }
      const body = parsed;
      if (body.models !== undefined && !Array.isArray(body.models)) {
        throw new ModelListError(GEMINI_MALFORMED_RESPONSE_MESSAGE);
      }

      // 応答の文字数が上限内でも、引数に展開すると V8 の個数制限を超える。
      const items = (body.models as RawModel[] | undefined) ?? [];
      for (const item of items) raw.push(item);
      const nextToken =
        typeof body.nextPageToken === "string" && body.nextPageToken.trim() !== ""
          ? body.nextPageToken.trim()
          : undefined;

      if (!nextToken) {
        pageToken = undefined;
        break;
      }
      if (seenTokens.has(nextToken)) {
        console.warn("PageViz: models.list の nextPageToken が重複したため、追加ページの取得を打ち切りました。");
        pageToken = undefined;
        break;
      }
      seenTokens.add(nextToken);
      pageToken = nextToken;
      if (page + 1 === MAX_PAGES) {
        console.warn(`PageViz: models.list が ${MAX_PAGES} ページを超えたため、取得を打ち切りました。`);
      }
    } catch (error) {
      if (options?.signal?.aborted) throw new DOMException("aborted", "AbortError");
      if (error instanceof ModelListError) throw error;
      if (guard.timedOut) throw new ModelListError("応答に時間がかかりすぎたため中断しました。");
      throw new ModelListError(GEMINI_NETWORK_ERROR_MESSAGE);
    } finally {
      guard.dispose();
    }
  }

  return normalizeModels(raw);
}
