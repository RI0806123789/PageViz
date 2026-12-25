import { afterEach, describe, expect, it, vi } from "vitest";
import type { JobState } from "../shared/messages";
import { respond } from "./respond";
import { restrictStorageAccess } from "./storageAccess";

const KEY = "dummy-api-key-12345";

async function reply(promise: Promise<JobState>, readApiKey: () => Promise<string | null>): Promise<JobState> {
  return new Promise((resolve) => {
    expect(respond(promise, resolve, readApiKey)).toBe(true);
  });
}

describe("respond（#46: 予期しない例外の応答で、API キーを伏せる）", () => {
  it("成功した状態は、そのまま返す", async () => {
    expect(await reply(Promise.resolve({ status: "done" }), () => Promise.resolve(KEY))).toEqual({ status: "done" });
  });

  it("予期しない例外のメッセージに含まれる API キーを伏せる", async () => {
    const state = await reply(Promise.reject(new Error(`failed: key=${KEY}`)), () => Promise.resolve(KEY));
    expect(state.status).toBe("error");
    if (state.status !== "error") return;
    expect(state.code).toBe("UNKNOWN");
    expect(state.message).toContain("予期しないエラーが発生しました");
    expect(state.message).not.toContain(KEY);
  });

  it("キーを読めなくても、応答する", async () => {
    const state = await reply(Promise.reject(new Error("boom")), () => Promise.reject(new Error("storage")));
    expect(state).toMatchObject({ status: "error", code: "UNKNOWN" });
  });
});

describe("restrictStorageAccess（#46）", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("storage.local と storage.session を、信頼できる文脈だけに限る", async () => {
    const local = vi.fn(() => Promise.resolve());
    const session = vi.fn(() => Promise.resolve());
    vi.stubGlobal("chrome", { storage: { local: { setAccessLevel: local }, session: { setAccessLevel: session } } });
    await restrictStorageAccess();
    expect(local).toHaveBeenCalledWith({ accessLevel: "TRUSTED_CONTEXTS" });
    expect(session).toHaveBeenCalledWith({ accessLevel: "TRUSTED_CONTEXTS" });
  });

  it("setAccessLevel がなければ、非対応のエラーにする", async () => {
    vi.stubGlobal("chrome", { storage: { local: {}, session: { setAccessLevel: () => Promise.reject(new Error("x")) } } });
    await expect(restrictStorageAccess()).rejects.toMatchObject({ code: "STORAGE_ACCESS_FAILED", message: expect.stringContaining("Chrome を更新") });
  });

  it("setAccessLevel が拒否されたら、秘密情報を含まない制限のエラーにする", async () => {
    vi.stubGlobal("chrome", { storage: {
      local: { setAccessLevel: () => Promise.reject(new Error(KEY)) },
      session: { setAccessLevel: () => Promise.resolve() },
    } });
    await expect(restrictStorageAccess()).rejects.toMatchObject({ code: "STORAGE_ACCESS_FAILED", message: expect.not.stringContaining(KEY) });
  });
});

it("送信先の同期例外では再送しない", async () => {
  const send = vi.fn(() => {
    throw new Error("closed");
  });
  respond(Promise.resolve({ status: "idle" }), send, async () => KEY);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(send).toHaveBeenCalledTimes(1);
});

it("例外を文字列化できなくても安全な状態を返す", async () => {
  const state = await reply(Promise.reject(Object.create(null)), async () => KEY);
  expect(state).toMatchObject({ status: "error", code: "UNKNOWN" });
});
