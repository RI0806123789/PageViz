// ブラウザ内ストレージ。API キー・同意状態・設定は同期されない storage.local に保存する。
import { CONSENT_VERSION, DEFAULT_MODEL } from "./constants";
import { type ErrorCode, type JobState, type LoadingStage, jobStorageKey } from "./messages";

const KEY_API_KEY = "apiKey";
const KEY_CONSENT = "consent";
const KEY_SETTINGS = "settings";

interface Consent {
  version: number;
  acceptedAt: number;
}

export interface Settings {
  model: string;
}

const VALID_STAGES = new Set<LoadingStage>(["prepare", "extract", "generate", "render"]);
const VALID_ERROR_CODES = new Set<ErrorCode>([
  "NO_CONSENT",
  "NO_API_KEY",
  "UNSUPPORTED_PAGE",
  "EMPTY_PAGE",
  "EXTRACT_FAILED",
  "API_ERROR",
  "TIMEOUT",
  "RENDER_FAILED",
  "UNKNOWN",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractSavedModel(raw: unknown): string | null {
  if (!isRecord(raw) || typeof raw.model !== "string") return null;
  const trimmed = raw.model.trim();
  return trimmed !== "" ? trimmed : null;
}

function isValidJobState(value: unknown): value is JobState {
  if (!isRecord(value) || typeof value.status !== "string") return false;
  switch (value.status) {
    case "idle":
    case "done":
      return true;
    case "loading":
      return (
        typeof value.stage === "string" &&
        VALID_STAGES.has(value.stage as LoadingStage) &&
        typeof value.startedAt === "number" &&
        Number.isFinite(value.startedAt) &&
        typeof value.stageStartedAt === "number" &&
        Number.isFinite(value.stageStartedAt)
      );
    case "error":
      return (
        typeof value.code === "string" &&
        VALID_ERROR_CODES.has(value.code as ErrorCode) &&
        typeof value.message === "string"
      );
    default:
      return false;
  }
}

export async function getApiKey(): Promise<string | null> {
  const stored = await chrome.storage.local.get(KEY_API_KEY);
  const value = stored[KEY_API_KEY];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

export async function setApiKey(apiKey: string): Promise<void> {
  const trimmed = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!trimmed) {
    throw new Error("API キーが空です。");
  }
  await chrome.storage.local.set({ [KEY_API_KEY]: trimmed });
}

export async function clearApiKey(): Promise<void> {
  await chrome.storage.local.remove(KEY_API_KEY);
}

// 同意文面のバージョンが現行と一致する場合のみ「同意済み」とみなす。
export async function hasConsent(): Promise<boolean> {
  const stored = await chrome.storage.local.get(KEY_CONSENT);
  const consent = stored[KEY_CONSENT];
  return isRecord(consent) && consent.version === CONSENT_VERSION;
}

export async function giveConsent(): Promise<void> {
  const consent: Consent = { version: CONSENT_VERSION, acceptedAt: Date.now() };
  await chrome.storage.local.set({ [KEY_CONSENT]: consent });
}

export async function revokeConsent(): Promise<void> {
  await chrome.storage.local.remove(KEY_CONSENT);
}

export async function getSettings(): Promise<Settings> {
  const stored = await chrome.storage.local.get(KEY_SETTINGS);
  const model = extractSavedModel(stored[KEY_SETTINGS]);
  return { model: model ?? DEFAULT_MODEL };
}

// 利用者が明示的に選んで保存したモデル。まだ選んでいなければ null（既定値は含めない）。
export async function getSavedModel(): Promise<string | null> {
  const stored = await chrome.storage.local.get(KEY_SETTINGS);
  return extractSavedModel(stored[KEY_SETTINGS]);
}

export async function saveSettings(settings: Settings): Promise<void> {
  const model = typeof settings?.model === "string" ? settings.model.trim() : "";
  if (!model) {
    throw new Error("モデル名が空です。");
  }
  await chrome.storage.local.set({ [KEY_SETTINGS]: { model } });
}

// 処理状態はタブごとに storage.session へ置く（サービスワーカーが停止しても残り、
// ポップアップは変更イベントで購読できる）。破損していたら idle にフォールバックする。
export async function getJobState(tabId: number): Promise<JobState> {
  const key = jobStorageKey(tabId);
  const stored = await chrome.storage.session.get(key);
  const raw = stored[key];
  return isValidJobState(raw) ? raw : { status: "idle" };
}

export async function setJobState(tabId: number, state: JobState): Promise<void> {
  const key = jobStorageKey(tabId);
  if (state.status === "idle") {
    await chrome.storage.session.remove(key);
  } else {
    await chrome.storage.session.set({ [key]: state });
  }
}
