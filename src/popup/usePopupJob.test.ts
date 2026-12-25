// ポップアップの状態と操作（usePopupJob.ts。#126）。以前は、実 Chromium の e2e/ui.mjs でしか確かめられなかった
// 非同期の競合（遅れて返った応答・中止の間に届いた古い状態）を、偽の deps で確かめる。
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackgroundRequest, JobState } from "../shared/messages";
import { flush, renderHookForTest } from "../ui/renderHookForTest";
import { type PopupJobDeps, usePopupJob } from "./usePopupJob";

const TAB = 7;

/** 外から解決できる Promise（応答を、好きな時点で返すため）。 */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDeps(respond: (request: BackgroundRequest) => Promise<unknown>) {
  let emit: (state: JobState) => void = () => undefined;
  const deps: PopupJobDeps = {
    queryActiveTabId: async () => TAB,
    sendMessage: vi.fn(respond),
    subscribeJobState: vi.fn((_tabId: number, onChange: (state: JobState) => void) => {
      emit = onChange;
      return () => {
        emit = () => undefined;
      };
    }),
    giveConsent: vi.fn(async () => undefined),
  };
  return { deps, emit: (state: JobState) => emit(state) };
}

const loading: JobState = { status: "loading", stage: "generate", startedAt: 1, stageStartedAt: 2 };
let unmount: (() => void) | null = null;
afterEach(() => {
  unmount?.();
  unmount = null;
});

describe("usePopupJob", () => {
  it("開いたとき、対象のタブの状態を読み、変化を購読する", async () => {
    const { deps, emit } = makeDeps(async () => ({ status: "done" }));
    const hook = renderHookForTest(() => usePopupJob(deps));
    unmount = hook.unmount;
    await flush();
    expect(hook.current()).toMatchObject({ tabId: TAB, ready: true, job: { status: "done" } });
    expect(deps.sendMessage).toHaveBeenCalledWith({ type: "GET_STATE", tabId: TAB });

    emit(loading);
    await flush();
    expect(hook.current().job).toEqual(loading);
  });

  it("中止の応答を待つ間に届いた、古い「処理中」の状態では、画面を戻さない（#50）", async () => {
    const cancelReply = deferred<unknown>();
    const { deps, emit } = makeDeps(async (request) => (request.type === "CANCEL" ? cancelReply.promise : loading));
    const hook = renderHookForTest(() => usePopupJob(deps));
    unmount = hook.unmount;
    await flush();

    void hook.current().cancel();
    await flush();
    emit(loading); // 中止の前にサービスワーカーが書いた状態が、遅れて届く
    await flush();
    expect(hook.current()).toMatchObject({ job: { status: "idle" }, cancelled: true });

    cancelReply.resolve({ status: "idle" });
    await flush();
    expect(hook.current()).toMatchObject({ job: { status: "idle" }, cancelled: true });
  });

  it("中止の後に遅れて返った START の応答は、画面を上書きしない（操作の世代番号）", async () => {
    const startReply = deferred<unknown>();
    const { deps } = makeDeps(async (request) => {
      if (request.type === "START") return startReply.promise;
      return { status: "idle" };
    });
    const hook = renderHookForTest(() => usePopupJob(deps));
    unmount = hook.unmount;
    await flush();

    void hook.current().start();
    await flush();
    expect(hook.current().job).toMatchObject({ status: "loading", stage: "prepare" });
    void hook.current().cancel();
    await flush();
    startReply.resolve({ status: "done" });
    await flush();
    expect(hook.current().job).toEqual({ status: "idle" });
  });

  it("START が NO_API_KEY なら、待機に戻して、キーの案内を出す。NO_CONSENT なら、同意の画面を出す", async () => {
    let code = "NO_API_KEY";
    const { deps } = makeDeps(async (request) =>
      request.type === "START" ? { status: "error", code, message: "m" } : { status: "idle" },
    );
    const hook = renderHookForTest(() => usePopupJob(deps));
    unmount = hook.unmount;
    await flush();

    await hook.current().start();
    await flush();
    expect(hook.current()).toMatchObject({ job: { status: "idle" }, needsApiKey: true, showConsent: false });

    code = "NO_CONSENT";
    await hook.current().start();
    await flush();
    expect(hook.current()).toMatchObject({ job: { status: "idle" }, needsApiKey: false, showConsent: true });
  });

  it("同意の保存に失敗したら、エラーを出し、同意の操作を終える（try/finally。#126）", async () => {
    const { deps } = makeDeps(async () => ({ status: "idle" }));
    vi.mocked(deps.giveConsent).mockRejectedValueOnce(new Error("保存できない"));
    const hook = renderHookForTest(() => usePopupJob(deps));
    unmount = hook.unmount;
    await flush();

    await hook.current().accept();
    await flush();
    expect(hook.current()).toMatchObject({ accepting: false, showConsent: false, job: { status: "error", code: "UNKNOWN" } });
    expect(deps.sendMessage).not.toHaveBeenCalledWith({ type: "START", tabId: TAB });
  });

  it("同意を保存できたら、同意の操作を終えて、開始する", async () => {
    const { deps } = makeDeps(async (request) => (request.type === "START" ? { status: "done" } : { status: "idle" }));
    const hook = renderHookForTest(() => usePopupJob(deps));
    unmount = hook.unmount;
    await flush();

    await hook.current().accept();
    await flush();
    expect(deps.sendMessage).toHaveBeenCalledWith({ type: "START", tabId: TAB });
    expect(hook.current()).toMatchObject({ accepting: false, showConsent: false, job: { status: "done" } });
  });

  it("サービスワーカーの応答の形が壊れていたら、通信の失敗として、エラーを出す", async () => {
    const { deps } = makeDeps(async (request) => (request.type === "START" ? { nonsense: true } : { status: "idle" }));
    const hook = renderHookForTest(() => usePopupJob(deps));
    unmount = hook.unmount;
    await flush();
    await hook.current().start();
    await flush();
    expect(hook.current().job).toMatchObject({ status: "error", code: "UNKNOWN" });
  });
});

it("GET_STATE 送信時の完了通知を取りこぼさず古い応答を無視する", async () => {
  const h = makeDeps(async () => {
    h.emit({ status: "done" });
    return loading;
  });
  const hook = renderHookForTest(() => usePopupJob(h.deps));
  unmount = hook.unmount;
  await flush();
  expect(h.deps.subscribeJobState).toHaveBeenCalledBefore(vi.mocked(h.deps.sendMessage));
  expect(hook.current().job.status).toBe("done");
});
