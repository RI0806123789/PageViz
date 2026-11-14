// ブラウザ内ストレージ。API キー・同意状態・設定は同期されない storage.local に保存する。
import { CONSENT_VERSION, DEFAULT_MODEL } from "./constants";
import { type JobState, jobStorageKey } from "./messages";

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

export async function getApiKey(): Promise<string | null> {
  const stored = await chrome.storage.local.get(KEY_API_KEY);
  const value = stored[KEY_API_KEY];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

export async function setApiKey(apiKey: string): Promise<void> {
  await chrome.storage.local.set({ [KEY_API_KEY]: apiKey.trim() });
}

export async function clearApiKey(): Promise<void> {
  await chrome.storage.local.remove(KEY_API_KEY);
}

// 同意文面のバージョンが現行と一致する場合のみ「同意済み」とみなす。
export async function hasConsent(): Promise<boolean> {
  const stored = await chrome.storage.local.get(KEY_CONSENT);
  const consent = stored[KEY_CONSENT] as Consent | undefined;
  return consent?.version === CONSENT_VERSION;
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
  const settings = stored[KEY_SETTINGS] as Partial<Settings> | undefined;
  const model = settings?.model?.trim();
  return { model: model ? model : DEFAULT_MODEL };
}

// 利用者が明示的に選んで保存したモデル。まだ選んでいなければ null（既定値は含めない）。
export async function getSavedModel(): Promise<string | null> {
  const stored = await chrome.storage.local.get(KEY_SETTINGS);
  const settings = stored[KEY_SETTINGS] as Partial<Settings> | undefined;
  const model = settings?.model?.trim();
  return model ? model : null;
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ [KEY_SETTINGS]: { model: settings.model.trim() } });
}

// 処理状態はタブごとに storage.session へ置く（サービスワーカーが停止しても残り、
// ポップアップは変更イベントで購読できる）。
export async function getJobState(tabId: number): Promise<JobState> {
  const key = jobStorageKey(tabId);
  const stored = await chrome.storage.session.get(key);
  return (stored[key] as JobState | undefined) ?? { status: "idle" };
}

export async function setJobState(tabId: number, state: JobState): Promise<void> {
  const key = jobStorageKey(tabId);
  if (state.status === "idle") {
    await chrome.storage.session.remove(key);
  } else {
    await chrome.storage.session.set({ [key]: state });
  }
}
