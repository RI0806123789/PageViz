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
function groupRank(id: string): number {
  if (id.endsWith("-latest")) return 0;
  if (/(preview|exp)/i.test(id)) return 2;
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
    const id = model.name?.replace(/^models\//, "");
    if (!id || seen.has(id)) continue;
    if (!id.startsWith("gemini")) continue;
    if (NOT_FOR_TEXT.test(id)) continue;
    if (!model.supportedGenerationMethods?.includes("generateContent")) continue;

    seen.add(id);
    // 表示名が ID と同じなら、重複して見えないよう ID だけにする。
    const name = model.displayName?.trim();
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

/** 認証（API キーの確認）を兼ねて、使えるモデルの一覧を取得する。 */
export async function listModels(apiKey: string): Promise<ModelInfo[]> {
  const raw: RawModel[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < MAX_PAGES; page++) {
    const query = `pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(`${GEMINI_ENDPOINT}?${query}`, {
        headers: { "x-goog-api-key": apiKey },
        signal: controller.signal,
      });
      const body = (await response.json().catch(() => ({}))) as { models?: RawModel[]; nextPageToken?: string };

      if (!response.ok) {
        throw new ModelListError(describeApiError(parseApiError(response.status, body), [apiKey]));
      }
      raw.push(...(body.models ?? []));
      pageToken = body.nextPageToken;
    } catch (error) {
      if (error instanceof ModelListError) throw error;
      if (timedOut) throw new ModelListError("応答に時間がかかりすぎたため中断しました。");
      throw new ModelListError("Gemini API に接続できませんでした。ネットワークを確認してください。");
    } finally {
      clearTimeout(timer);
    }

    if (!pageToken) break;
  }

  return normalizeModels(raw);
}
