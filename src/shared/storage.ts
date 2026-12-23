// ブラウザ内ストレージ。API キー・同意状態・設定は同期されない storage.local に保存する。
// chrome.storage のキー・読み書き・変更の購読は、ここにまとめる（#118）。ほかのファイルは、キーの文字列を書かない。
import { CONSENT_VERSION, DEFAULT_MODEL } from "./constants";
import { isRecord } from "./guards";
import { type JobState, idleState, parseJobState } from "./messages";

/** storage.local のキー（API キー・同意・設定）。 */
export const STORAGE_KEYS = { apiKey: "apiKey", consent: "consent", settings: "settings" } as const;
export type LocalStorageKey = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS];
const LOCAL_KEYS: readonly LocalStorageKey[] = Object.values(STORAGE_KEYS);

const KEY_API_KEY = STORAGE_KEYS.apiKey;
const KEY_CONSENT = STORAGE_KEYS.consent;
const KEY_SETTINGS = STORAGE_KEYS.settings;

/** storage.session の、タブごとの処理状態のキー。 */
export const jobStorageKey = (tabId: number): string => `job:${tabId}`;

// 図解を表示したページの URL（# 以前）の、storage.session のキー（jobs.ts から移した。#118）。
const pageUrlKey = (tabId: number): string => `jobUrl:${tabId}`;

interface Consent {
  version: number;
  acceptedAt: number;
}

export interface Settings {
  model: string;
}

function extractSavedModel(raw: unknown): string | null {
  if (!isRecord(raw) || typeof raw.model !== "string") return null;
  const trimmed = raw.model.trim();
  return trimmed !== "" ? trimmed : null;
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

// 利用者が明示的に選んで保存したモデル。まだ選んでいなければ null（既定値は含めない）。
export async function getSavedModel(): Promise<string | null> {
  const stored = await chrome.storage.local.get(KEY_SETTINGS);
  return extractSavedModel(stored[KEY_SETTINGS]);
}

// 実際に使う設定。保存済みのモデルがなければ、既定のモデルにする。
export async function getSettings(): Promise<Settings> {
  return { model: (await getSavedModel()) ?? DEFAULT_MODEL };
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
  return parseJobState(stored[key]) ?? idleState();
}

export async function setJobState(tabId: number, state: JobState): Promise<void> {
  const key = jobStorageKey(tabId);
  if (state.status === "idle") {
    await chrome.storage.session.remove(key);
  } else {
    await chrome.storage.session.set({ [key]: state });
  }
}

// 処理状態の変化を購読する（ポップアップ）。取り除かれた（newValue がない）・形が壊れている状態は、待機として扱う
// （getJobState と同じ）。返す関数で、購読をやめる。
export function subscribeJobState(tabId: number, onChange: (state: JobState) => void): () => void {
  const key = jobStorageKey(tabId);
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area !== "session" || !(key in changes)) return;
    onChange(parseJobState(changes[key]?.newValue) ?? idleState());
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

// storage.local（API キー・同意・設定）の変化を購読する（設定画面）。変わったキーの集合を渡す（ほかのキーの変化は、
// 知らせない）。返す関数で、購読をやめる。
export function subscribeLocalChanges(onChange: (changed: ReadonlySet<LocalStorageKey>) => void): () => void {
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area !== "local") return;
    const changed = new Set(LOCAL_KEYS.filter((key) => key in changes));
    if (changed.size > 0) onChange(changed);
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

// ---------- 図解を表示したページの URL（storage.session） ----------
// サービスワーカーが止まって、メモリの記録が失われた後でも、「表示中のページと同じページ内の移動（#hash）か」を
// 見分けるために置く。状態が done のときだけ参照するので、古い値が残っていても害はない（次の done で上書きする）。

export async function getPageUrl(tabId: number): Promise<string | undefined> {
  const key = pageUrlKey(tabId);
  const stored = await chrome.storage.session.get(key);
  const value = stored[key];
  return typeof value === "string" ? value : undefined;
}

export async function setPageUrl(tabId: number, url: string): Promise<void> {
  await chrome.storage.session.set({ [pageUrlKey(tabId)]: url });
}

export async function removePageUrl(tabId: number): Promise<void> {
  await chrome.storage.session.remove(pageUrlKey(tabId));
}
