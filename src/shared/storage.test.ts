import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MODEL } from "./constants";
import { getApiKey, getJobState, getSavedModel, getSettings, hasConsent, saveSettings, setApiKey } from "./storage";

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
