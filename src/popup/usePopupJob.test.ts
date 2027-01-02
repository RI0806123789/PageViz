// ポップアップの状態と操作（usePopupJob.ts。#126）。以前は、実 Chromium の e2e/ui.mjs でしか確かめられなかった
// 非同期の競合（遅れて返った応答・中止の間に届いた古い状態）を、偽の deps で確かめる。
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackgroundRequest, JobState } from "../shared/messages";
import { flush, renderHookForTest } from "../ui/renderHookForTest";
import {
  CANCEL_REPLY_TIMEOUT_MS,
  type PopupJobDeps,
  STATE_REPLY_TIMEOUT_MS,
  STATE_SLOW_MS,
  usePopupJob,
} from "./usePopupJob";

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

describe("中止の要求が失敗した（#303）", () => {
  /** 生成中の画面を開く。CANCEL と、その後の GET_STATE の応答は、テストごとに決める。 */
  async function openLoading(onCancel: () => Promise<unknown>, onRecheck: () => Promise<unknown>) {
    let cancelSent = false;
    const made = makeDeps(async (request) => {
      if (request.type === "CANCEL") {
        cancelSent = true;
        return onCancel();
      }
      if (request.type === "GET_STATE") return cancelSent ? onRecheck() : loading;
      return { status: "idle" };
    });
    const hook = renderHookForTest(() => usePopupJob(made.deps));
    unmount = hook.unmount;
    await flush();
    expect(hook.current().job).toEqual(loading);
    return { ...made, hook };
  }
  const fail = () => Promise.reject(new Error("通信失敗"));

  it.each([
    ["拒否", fail],
    ["不正な応答", async () => ({ nonsense: true })],
    ["応答なし（undefined）", async () => undefined],
  ])("%s: まだ生成中なら、生成中の画面に戻し、中止できなかったと知らせて、再試行を受け付ける", async (_name, onCancel) => {
    const { deps, hook } = await openLoading(onCancel, async () => loading);
    await hook.current().cancel();
    await flush();
    expect(hook.current()).toMatchObject({ job: loading, cancelled: false, cancelFailed: true });

    vi.mocked(deps.sendMessage).mockResolvedValueOnce({ status: "idle" });
    await hook.current().cancel();
    await flush();
    expect(hook.current()).toMatchObject({ job: { status: "idle" }, cancelled: true, cancelFailed: false });
  });

  it("応答が届かなくても、待機に戻ったと確かめられたら、中止の案内を出す", async () => {
    const { hook } = await openLoading(fail, async () => ({ status: "idle" }));
    await hook.current().cancel();
    await flush();
    expect(hook.current()).toMatchObject({ job: { status: "idle" }, cancelled: true, cancelFailed: false });
  });

  it("再取得した状態が done なら、完了を表示する（#91 と同じ）", async () => {
    const { hook } = await openLoading(fail, async () => ({ status: "done" }));
    await hook.current().cancel();
    await flush();
    expect(hook.current()).toMatchObject({ job: { status: "done" }, cancelled: false, cancelFailed: false });
  });

  it.each([["拒否", fail], ["不正な応答", async () => null]])(
    "状態の再取得も失敗（%s）したら、確認できないことと対処を示す",
    async (_name, onRecheck) => {
      const { hook } = await openLoading(fail, onRecheck);
      await hook.current().cancel();
      await flush();
      expect(hook.current()).toMatchObject({
        cancelled: false,
        job: { status: "error", message: expect.stringMatching(/確認できませんでした.*開き直し/) },
      });
    },
  );

  it("再取得も失敗したら、中止を待つ間に届いていた完了の通知を使う", async () => {
    const reply = deferred<unknown>();
    const { emit, hook } = await openLoading(() => reply.promise, fail);
    const pending = hook.current().cancel();
    emit({ status: "done" });
    reply.reject(new Error("通信失敗"));
    await pending;
    await flush();
    expect(hook.current()).toMatchObject({ job: { status: "done" }, cancelled: false });
  });

  it("再取得を待つ間に届いた変更の通知を、古い応答で上書きしない", async () => {
    const recheck = deferred<unknown>();
    const { emit, hook } = await openLoading(fail, () => recheck.promise);
    const pending = hook.current().cancel();
    await flush();
    expect(hook.current().cancelled).toBe(false); // 確かめる前に、中止できたと言わない
    emit({ status: "done" });
    recheck.resolve(loading);
    await pending;
    await flush();
    expect(hook.current()).toMatchObject({ job: { status: "done" }, cancelled: false, cancelFailed: false });
  });

  it.each(["CANCEL", "GET_STATE"])("直後に再実行したら、遅れて失敗した %s で、新しい処理の表示を上書きしない", async (late) => {
    const reply = deferred<unknown>();
    const startReply = deferred<unknown>();
    const { deps, hook } = await openLoading(
      late === "CANCEL" ? () => reply.promise : fail,
      late === "CANCEL" ? fail : () => reply.promise,
    );
    const pending = hook.current().cancel();
    await flush();
    vi.mocked(deps.sendMessage).mockReturnValueOnce(startReply.promise);
    const next = hook.current().start();
    await flush();
    const calls = vi.mocked(deps.sendMessage).mock.calls.length;
    reply.reject(new Error("遅れた失敗"));
    await pending;
    await flush();
    expect(hook.current()).toMatchObject({
      job: { status: "loading", stage: "prepare" }, cancelled: false, cancelFailed: false,
    });
    expect(deps.sendMessage).toHaveBeenCalledTimes(calls); // 古い中止のために、状態を読み直さない
    startReply.resolve({ status: "done" });
    await next;
    await flush();
    expect(hook.current().job).toEqual({ status: "done" });
  });

  it("応答がいつまでも返らなければ、待つのをやめて状態を確かめる。遅れて待機に戻った通知は反映する", async () => {
    vi.useFakeTimers();
    try {
      const { emit, hook } = await openLoading(() => new Promise(() => undefined), async () => loading);
      void hook.current().cancel();
      await flush();
      expect(hook.current().cancelled).toBe(true);
      vi.advanceTimersByTime(CANCEL_REPLY_TIMEOUT_MS);
      await flush(10);
      expect(hook.current()).toMatchObject({ job: loading, cancelled: false, cancelFailed: true });
      emit({ status: "idle" });
      await flush();
      expect(hook.current()).toMatchObject({ job: { status: "idle" }, cancelFailed: false });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("usePopupJob: 開いたときの確認が失敗・停止した場合（#317）", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["タブがない", async (): Promise<number | undefined> => undefined],
    ["タブの取得に失敗", async () => Promise.reject(new Error("no tabs"))],
  ] as const)("%s なら、その旨を伝え、再試行で復旧する", async (_label, query) => {
    const { deps } = makeDeps(async () => ({ status: "idle" }));
    const queryActiveTabId = vi.fn<PopupJobDeps["queryActiveTabId"]>(query);
    const failing: PopupJobDeps = { ...deps, queryActiveTabId };
    const hook = renderHookForTest(() => usePopupJob(failing));
    unmount = hook.unmount;
    await flush();
    expect(hook.current()).toMatchObject({ ready: false, startupNotice: "noTab", tabId: null });

    queryActiveTabId.mockResolvedValue(TAB);
    hook.current().retry();
    await flush();
    await flush();
    expect(hook.current()).toMatchObject({ ready: true, startupNotice: null, tabId: TAB });
  });

  it("GET_STATE が拒否されたら、生成を始められるようにせず、再試行を出す", async () => {
    const { deps } = makeDeps(async () => Promise.reject(new Error("no receiver")));
    const hook = renderHookForTest(() => usePopupJob(deps));
    unmount = hook.unmount;
    await flush();
    expect(hook.current()).toMatchObject({ ready: false, startupNotice: "failed" });
  });

  it("応答がなければ待機中と伝え、時間切れで再試行にし、古い応答は新しい状態を上書きしない", async () => {
    vi.useFakeTimers();
    const first = deferred<unknown>();
    let calls = 0;
    const { deps } = makeDeps(async (): Promise<unknown> => (++calls === 1 ? first.promise : { status: "done" }));
    const hook = renderHookForTest(() => usePopupJob(deps));
    unmount = hook.unmount;
    await vi.advanceTimersByTimeAsync(STATE_SLOW_MS);
    await flush();
    expect(hook.current()).toMatchObject({ ready: false, startupNotice: "slow" });

    await vi.advanceTimersByTimeAsync(STATE_REPLY_TIMEOUT_MS - STATE_SLOW_MS);
    await flush();
    expect(hook.current()).toMatchObject({ ready: false, startupNotice: "failed" });

    hook.current().retry();
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    first.resolve({ status: "idle" });
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(hook.current()).toMatchObject({ ready: true, startupNotice: null, job: { status: "done" } });
  });

  it("確認できなかった後でも、状態の通知が届けば使えるようになる", async () => {
    const { deps, emit } = makeDeps(async () => Promise.reject(new Error("no receiver")));
    const hook = renderHookForTest(() => usePopupJob(deps));
    unmount = hook.unmount;
    await flush();

    emit(loading);
    await flush();
    expect(hook.current()).toMatchObject({ ready: true, startupNotice: null, job: loading });
  });
});
