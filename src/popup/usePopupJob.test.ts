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

  it.each<JobState>([
    { status: "idle" },
    { status: "done" },
    { status: "error", code: "UNKNOWN", message: "失敗" },
  ])("START の応答前でも $status の通知で次の操作を受け付ける", async (terminal) => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const { deps, emit } = makeDeps(async () => ({ status: "idle" }));
    const hook = renderHookForTest(() => usePopupJob(deps));
    unmount = hook.unmount;
    await flush();
    vi.mocked(deps.sendMessage).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const pending = hook.current().start();
    emit(loading);
    void hook.current().start();
    expect(deps.sendMessage).toHaveBeenCalledTimes(2); // GET_STATE と最初の START

    emit(terminal);
    await flush();
    const next = hook.current().start();
    expect(deps.sendMessage).toHaveBeenCalledTimes(3);
    first.resolve({ status: "done" });
    await pending;
    await flush();
    expect(hook.current().job.status).toBe("loading");
    await hook.current().start();
    expect(deps.sendMessage).toHaveBeenCalledTimes(3);
    second.resolve({ status: "idle" });
    await next;
  });

  it("解除中の通知で二重送信を許さず、古い RESTORE の応答で次の解除中の表示を消さない", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const { deps, emit } = makeDeps(async () => ({ status: "done" }));
    const hook = renderHookForTest(() => usePopupJob(deps));
    unmount = hook.unmount;
    await flush();
    vi.mocked(deps.sendMessage).mockReturnValueOnce(first.promise);
    const pending = hook.current().restore();
    emit({ status: "idle" });
    await hook.current().restore();
    await flush();
    expect(deps.sendMessage).toHaveBeenCalledTimes(2);
    expect(deps.sendMessage).toHaveBeenLastCalledWith({ type: "RESTORE", tabId: TAB });
    expect(hook.current().submitting).toBe(true);

    await hook.current().cancel();
    await flush();
    expect(hook.current().submitting).toBe(false);
    vi.mocked(deps.sendMessage).mockReturnValueOnce(second.promise);
    const next = hook.current().restore();
    first.resolve({ status: "idle" });
    await pending;
    await flush();
    expect(hook.current()).toMatchObject({ submitting: true, job: { status: "done" } });
    second.resolve({ status: "idle" });
    await next;
    await flush();
    expect(hook.current()).toMatchObject({ submitting: false, job: { status: "idle" } });
  });

  it("解除の通信に失敗したらエラーを表示し、再試行を受け付ける", async () => {
    const { deps } = makeDeps(async (request) => request.type === "RESTORE" ? { status: "idle" } : { status: "done" });
    const hook = renderHookForTest(() => usePopupJob(deps));
    unmount = hook.unmount;
    await flush();
    vi.mocked(deps.sendMessage).mockRejectedValueOnce(new Error("通信失敗"));
    await hook.current().restore();
    await flush();
    expect(hook.current()).toMatchObject({ submitting: false, job: { status: "error", code: "UNKNOWN" } });
    await hook.current().restore();
    await flush();
    expect(hook.current()).toMatchObject({ submitting: false, job: { status: "idle" } });
  });

  it("中止が間に合わず CANCEL が done を返したら、中止の案内を消して完了を表示する（#91）", async () => {
    const { deps } = makeDeps(async (request) => request.type === "CANCEL" ? { status: "done" } : loading);
    const hook = renderHookForTest(() => usePopupJob(deps));
    unmount = hook.unmount;
    await flush();
    await hook.current().cancel();
    await flush();
    expect(hook.current()).toMatchObject({ cancelled: false, job: { status: "done" } });
  });

  it.each<JobState>([
    { status: "done" },
    { status: "error", code: "UNKNOWN", message: "失敗" },
  ])("NO_API_KEY の後に $status の通知が届いたらキーの案内を消す", async (next) => {
    const { deps, emit } = makeDeps(async (request) => request.type === "START"
      ? { status: "error", code: "NO_API_KEY", message: "未設定" }
      : { status: "idle" });
    const hook = renderHookForTest(() => usePopupJob(deps));
    unmount = hook.unmount;
    await flush();
    await hook.current().start();
    await flush();
    expect(hook.current().needsApiKey).toBe(true);

    emit(next);
    await flush();
    expect(hook.current()).toMatchObject({ job: next, needsApiKey: false });
  });

  it("START が NO_API_KEY なら、待機に戻して、キーの案内を出す。NO_CONSENT なら、同意の画面を出す", async () => {
    let code = "NO_API_KEY";
    const { deps, emit } = makeDeps(async (request) => {
      if (request.type !== "START") return { status: "idle" };
      emit({ status: "idle" });
      return { status: "error", code, message: "m" };
    });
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
