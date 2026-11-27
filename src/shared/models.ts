// 使えるモデルの一覧（Gemini API の models.list）。
// API キーを認証した結果として一覧を取得し、設定画面のプルダウンに出す。
// モデル名の打ち間違い（例: 「gemini-」の付け忘れ）を防ぎ、保存済みのモデルが
// このキーで使えるかも確認できる。
import { GEMINI_ENDPOINT } from "./constants";
import { describeApiError, parseApiError } from "./geminiError";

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
const NOT_FOR_TEXT = /(tts|image|live|audio|embedding|aqa|imagen|veo|lyria|robotics|computer-use|deep-research|antigravity)/i;

// 並び順: 別名（-latest: 自動で最新に切り替わる）→ 安定版 → プレビュー・実験版。
// それぞれの中では、新しい版が上（数字を数として比べる）。
// 単語の途中（express 等）に誤一致しないよう、区切り（先頭・末尾・ハイフン・ドット）単位で判定する。
const PREVIEW_SEGMENT = /(?:^|[-.])(?:preview|exp|experimental)(?:$|[-.\d])/i;

function groupRank(id: string): number {
  if (id.endsWith("-latest")) return 0;
  if (PREVIEW_SEGMENT.test(id)) return 2;
  return 1;
}

export function sortModels(models: ModelInfo[]): ModelInfo[] {
  return [...models].sort((a, b) => {
    const byGroup = groupRank(a.id) - groupRank(b.id);
    if (byGroup !== 0) return byGroup;
    return b.id.localeCompare(a.id, "en", { numeric: true });
  });
}

/** models.list の応答を、図解の生成に使えるモデルだけに整える。 */
export function normalizeModels(raw: RawModel[]): ModelInfo[] {
  const seen = new Set<string>();
  const models: ModelInfo[] = [];

  for (const model of raw) {
    if (typeof model !== "object" || model === null) continue;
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
  const flash = stable.find((model) => /-flash$/.test(model.id));
  const flashLite = stable.find((model) => /-flash-lite$/.test(model.id));
  return (flash ?? flashLite ?? models[0])?.id ?? null;
}

const MAX_PAGES = 5;
const REQUEST_TIMEOUT_MS = 15_000;
// HTTP ヘッダーとして安全に送れる印字可能 ASCII 文字（全角文字や途中の空白があると fetch が TypeError を投げるため事前に弾く）
const VALID_HEADER_KEY = /^[\x21-\x7e]+$/;

export interface ListModelsOptions {
  signal?: AbortSignal;
}

/** 認証（API キーの確認）を兼ねて、使えるモデルの一覧を取得する。 */
export async function listModels(apiKey: string, options?: ListModelsOptions): Promise<ModelInfo[]> {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!key || !VALID_HEADER_KEY.test(key)) {
    throw new ModelListError("API キーが無効です。空白や全角文字が含まれていないか確認してください。");
  }
  if (options?.signal?.aborted) {
    throw new DOMException("aborted", "AbortError");
  }

  const raw: RawModel[] = [];
  const seenTokens = new Set<string>();
  let pageToken: string | undefined;

  for (let page = 0; page < MAX_PAGES; page++) {
    const query = `pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);
    const onAbort = (): void => controller.abort();
    options?.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const response = await fetch(`${GEMINI_ENDPOINT}?${query}`, {
        headers: { "x-goog-api-key": key },
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorBody = await response.json().catch(() => ({}));
        throw new ModelListError(describeApiError(parseApiError(response.status, errorBody), [apiKey, key]));
      }

      const text = await response.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new ModelListError("Gemini API から不正な形式の応答が返されました。");
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new ModelListError("Gemini API から不正な形式の応答が返されました。");
      }
      const body = parsed as { models?: unknown; nextPageToken?: unknown };
      if (body.models !== undefined && !Array.isArray(body.models)) {
        throw new ModelListError("Gemini API から不正な形式の応答が返されました。");
      }

      raw.push(...((body.models as RawModel[] | undefined) ?? []));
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
      if (timedOut) throw new ModelListError("応答に時間がかかりすぎたため中断しました。");
      throw new ModelListError("Gemini API に接続できませんでした。ネットワークを確認してください。");
    } finally {
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", onAbort);
    }
  }

  return normalizeModels(raw);
}
