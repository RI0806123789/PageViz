import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MODEL } from "./constants";
import {
  STORAGE_KEYS,
  getApiKey,
  getJobState,
  getPageUrl,
  getSavedModel,
  getSettings,
  hasConsent,
  jobStorageKey,
  removePageUrl,
  saveSettings,
  setApiKey,
  setPageUrl,
  subscribeJobState,
  subscribeLocalChanges,
} from "./storage";

describe("storage の破損データ耐性と入力検証", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubStorage(localInit: Record<string, unknown> = {}, sessionInit: Record<string, unknown> = {}) {
    const localData = { ...localInit };
    const sessionData = { ...sessionInit };
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: localData[key] })),
          set: vi.fn(async (items: Record<string, unknown>) => Object.assign(localData, items)),
          remove: vi.fn(async (key: string) => {
            delete localData[key];
          }),
        },
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionData[key] })),
          set: vi.fn(async (items: Record<string, unknown>) => Object.assign(sessionData, items)),
          remove: vi.fn(async (key: string) => {
            delete sessionData[key];
          }),
        },
      },
    });
    return { localData, sessionData };
  }

  it("空白のみの API キーやモデル名の保存を拒否する", async () => {
    stubStorage();
    await expect(setApiKey("   ")).rejects.toThrow();
    expect(await getApiKey()).toBeNull();
    await expect(saveSettings({ model: "  " })).rejects.toThrow();
  });

  it("settings や consent が破損値でも例外にならず既定値・未同意にフォールバックする", async () => {
    stubStorage({ settings: { model: 12345 }, consent: "broken" });
    expect(await getSettings()).toEqual({ model: DEFAULT_MODEL });
    expect(await getSavedModel()).toBeNull();
    expect(await hasConsent()).toBe(false);
  });

  it("getSettings は、保存済みのモデルがあればそれ（前後の空白は除く）、なければ既定値。getSavedModel は既定値を含めない", async () => {
    stubStorage({ settings: { model: "  gemini-test  " } });
    expect(await getSavedModel()).toBe("gemini-test");
    expect(await getSettings()).toEqual({ model: "gemini-test" });

    stubStorage({});
    expect(await getSavedModel()).toBeNull();
    expect(await getSettings()).toEqual({ model: DEFAULT_MODEL });
  });

  it("storage.session の JobState が破損していても idle にフォールバックし、正常値はそのまま返す", async () => {
    const { sessionData } = stubStorage({}, {
      "job:1": { status: "loading", stage: "invalid-stage", startedAt: 1, stageStartedAt: 1 },
      "job:2": { status: "loading", stage: "generate", startedAt: NaN, stageStartedAt: 1 },
      "job:3": { status: "error", code: "UNKNOWN", message: "失敗" },
    });
    expect(await getJobState(1)).toEqual({ status: "idle" });
    expect(await getJobState(2)).toEqual({ status: "idle" });
    expect(await getJobState(3)).toEqual(sessionData["job:3"]);
  });
});

// chrome.storage のキー・URL の保存・変更の購読は、storage.ts にまとめてある（#118）
describe("storage のキーと変更の購読（#118）", () => {
  type Listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
  let listeners: Set<Listener>;
  let sessionData: Record<string, unknown>;

  function stubChrome(): void {
    listeners = new Set();
    sessionData = {};
    vi.stubGlobal("chrome", {
      storage: {
        onChanged: {
          addListener: (listener: Listener) => listeners.add(listener),
          removeListener: (listener: Listener) => listeners.delete(listener),
        },
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionData[key] })),
          set: vi.fn(async (items: Record<string, unknown>) => Object.assign(sessionData, items)),
          remove: vi.fn(async (key: string) => {
            delete sessionData[key];
          }),
        },
      },
    });
  }
  const emit = (changes: Record<string, chrome.storage.StorageChange>, area: string): void =>
    listeners.forEach((listener) => listener(changes, area));

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("STORAGE_KEYS は、保存しているキーの名前そのもの（以前の保存データと互換）", () => {
    expect(STORAGE_KEYS).toEqual({ apiKey: "apiKey", consent: "consent", settings: "settings" });
    expect(jobStorageKey(7)).toBe("job:7");
  });

  it("subscribeJobState: そのタブの session の変化だけを、解釈して渡す（取り除き・破損は待機）。解除できる", () => {
    stubChrome();
    const received: unknown[] = [];
    const stop = subscribeJobState(3, (state) => received.push(state));

    emit({ [jobStorageKey(3)]: { newValue: { status: "done" } } }, "session");
    emit({ [jobStorageKey(4)]: { newValue: { status: "done" } } }, "session"); // 別のタブ
    emit({ [jobStorageKey(3)]: { newValue: { status: "done" } } }, "local"); // 別の領域
    emit({ [jobStorageKey(3)]: { oldValue: { status: "done" } } }, "session"); // 取り除かれた
    emit({ [jobStorageKey(3)]: { newValue: { status: "broken" } } }, "session"); // 壊れている
    expect(received).toEqual([{ status: "done" }, { status: "idle" }, { status: "idle" }]);

    stop();
    expect(listeners.size).toBe(0);
  });

  it("subscribeLocalChanges: local の、知っているキーの変化だけを、集合で渡す", () => {
    stubChrome();
    const received: string[][] = [];
    const stop = subscribeLocalChanges((changed) => received.push([...changed].sort()));

    emit({ consent: { newValue: 1 }, apiKey: { newValue: "k" }, other: { newValue: 1 } }, "local");
    emit({ other: { newValue: 1 } }, "local"); // 知らないキーだけ → 知らせない
    emit({ settings: { newValue: {} } }, "session"); // 別の領域
    expect(received).toEqual([["apiKey", "consent"]]);

    stop();
    expect(listeners.size).toBe(0);
  });

  it("ページの URL を、タブごとに読み書き・削除できる（文字列でない値は、ないものとする）", async () => {
    stubChrome();
    expect(await getPageUrl(1)).toBeUndefined();
    await setPageUrl(1, "https://example.com/a");
    expect(await getPageUrl(1)).toBe("https://example.com/a");
    expect(sessionData).toEqual({ "jobUrl:1": "https://example.com/a" });
    await removePageUrl(1);
    expect(await getPageUrl(1)).toBeUndefined();
    sessionData["jobUrl:2"] = 123;
    expect(await getPageUrl(2)).toBeUndefined();
  });
});
