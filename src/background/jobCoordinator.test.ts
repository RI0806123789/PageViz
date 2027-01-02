// 処理の制御の本体（jobCoordinator.ts）。chrome.* にも、モジュールの外の状態にも触れないので、
// 偽の deps で、独立したインスタンスを作って確かめる（競合・中止・タブの閉鎖・サービスワーカーの再起動後）。
// chrome.* の実物との結線は、jobs.test.ts と E2E（e2e/extension.mjs・cancel.mjs）が確かめる。
import { describe, expect, it, vi } from "vitest";
import type { ContentRequest, JobState } from "../shared/messages";
import { JobCancelledError } from "./cancel";
import { GeminiError } from "./gemini";
import { JobError } from "./jobError";
import { type JobCoordinator, type JobDeps, createJobCoordinator } from "./jobCoordinator";

const TAB = 1;
const PAGE_URL = "https://example.com/page";
const API_KEY = "dummy-api-key-12345";

type SentMessage = { tabId: number; request: ContentRequest };

/** 偽の保存先・偽のページと、それにつなげた coordinator。restart() は、同じ保存先で、新しい coordinator を作る（サービスワーカーの再起動）。 */
function makeHarness({
  generateArtifact: generateOverride,
  sendToTab: sendOverride,
  injectContentScript: injectOverride,
  ...overrides
}: Partial<JobDeps> = {}) {
  const states = new Map<number, JobState>();
  const pageUrls = new Map<number, string>();
  const writes: Array<{ tabId: number; state: JobState }> = [];
  const sent: SentMessage[] = [];
  const config = {
    consent: true,
    apiKey: API_KEY as string | null,
    tabUrl: PAGE_URL as string | undefined,
    extractText: "あ".repeat(150),
    extractUrl: PAGE_URL,
  };
  let streamCounter = 0;

  const deps = {
    ensureStorageAccess: async (): Promise<void> => undefined,
    getJobState: async (tabId: number): Promise<JobState> => states.get(tabId) ?? { status: "idle" },
    loadPageUrl: async (tabId: number) => pageUrls.get(tabId),
    removePageUrl: async (tabId: number): Promise<void> => {
      pageUrls.delete(tabId);
    },
    hasConsent: async () => config.consent,
    getModel: async () => "gemini-test-model",
    getTabUrl: async () => config.tabUrl,
    createStreamId: (tabId: number) => `${tabId}-s${++streamCounter}`,
    now: () => 1000,
    ...overrides,
    // 呼び出しを数えたり、1 回だけ差し替えたりするものは、差し替えても、常に spy で包む
    setJobState: vi.fn(async (tabId: number, state: JobState): Promise<void> => {
      writes.push({ tabId, state });
      if (state.status === "idle") states.delete(tabId);
      else states.set(tabId, state);
    }),
    getApiKey: vi.fn(async () => config.apiKey),
    injectContentScript: vi.fn<JobDeps["injectContentScript"]>(injectOverride ?? (async () => undefined)),
    savePageUrl: vi.fn(async (tabId: number, url: string): Promise<void> => {
      pageUrls.set(tabId, url);
    }),
    sendToTab: vi.fn<JobDeps["sendToTab"]>(
      sendOverride ??
        (async (tabId, request) => {
          sent.push({ tabId, request });
          if (request.type === "EXTRACT") {
            return {
              ok: true,
              page: { title: "題", url: config.extractUrl, text: config.extractText, truncated: false },
            };
          }
          return { ok: true };
        }),
    ),
    generateArtifact: vi.fn<JobDeps["generateArtifact"]>(
      generateOverride ?? (async () => ({ streamed: false, html: "<p>ok</p>" })),
    ),
  } satisfies JobDeps;

  const coordinator: JobCoordinator = createJobCoordinator(deps);
  return {
    coordinator,
    deps,
    states,
    pageUrls,
    writes,
    sent,
    config,
    restart: (): JobCoordinator => createJobCoordinator(deps),
    /** 送った依頼の種類（順序どおり） */
    types: (): string[] => sent.map((message) => message.request.type),
    /** 書いた状態の段階（loading は stage、それ以外は status）。順序どおり。 */
    stages: (): string[] => writes.map(({ state }) => (state.status === "loading" ? state.stage : state.status)),
  };
}

/** 外から解放できる待機（処理を、途中の段階で止めておくため）。 */
function gate() {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

// マイクロタスク・タイマーを流す
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** 中止の信号で拒否する生成（本物の generateArtifact と同じく、打ち切られたら JobCancelledError を投げる）。 */
const hangUntilAborted: JobDeps["generateArtifact"] = (options) =>
  new Promise((_resolve, reject) => {
    options.signal?.addEventListener("abort", () => reject(new JobCancelledError()));
  });

describe("ストレージのアクセス制限", () => {
  it("制限の完了前は同意・キーを読まず、注入せず、完了後に進む", async () => {
    const waiting = gate();
    const hasConsent = vi.fn(async () => true);
    const h = makeHarness({ ensureStorageAccess: () => waiting.promise, hasConsent });
    const pending = h.coordinator.startJob(TAB);
    await tick();
    expect(hasConsent).not.toHaveBeenCalled();
    expect(h.deps.getApiKey).not.toHaveBeenCalled();
    expect(h.deps.injectContentScript).not.toHaveBeenCalled();
    waiting.open();
    expect(await pending).toMatchObject({ status: "done" });
  });

  it("制限の失敗を応答と状態に反映し、注入・生成しない", async () => {
    const h = makeHarness({
      ensureStorageAccess: async () => { throw new JobError("STORAGE_ACCESS_FAILED", "アクセス制限に失敗しました。"); },
    });
    expect(await h.coordinator.startJob(TAB)).toEqual({
      status: "error", code: "STORAGE_ACCESS_FAILED", message: "アクセス制限に失敗しました。",
    });
    expect(h.states.get(TAB)).toMatchObject({ code: "STORAGE_ACCESS_FAILED" });
    expect(h.deps.getApiKey).not.toHaveBeenCalled();
    expect(h.deps.injectContentScript).not.toHaveBeenCalled();
    expect(h.deps.generateArtifact).not.toHaveBeenCalled();
  });

  it("制限を待っている間に中止されたら、遅れて成功しても注入しない", async () => {
    const waiting = gate();
    const h = makeHarness({ ensureStorageAccess: () => waiting.promise });
    const pending = h.coordinator.startJob(TAB);
    await tick();
    await h.coordinator.cancelJob(TAB);
    waiting.open();
    expect(await pending).toEqual({ status: "idle" });
    expect(h.deps.injectContentScript).not.toHaveBeenCalled();
    expect(h.deps.generateArtifact).not.toHaveBeenCalled();
    expect(h.states.has(TAB)).toBe(false);
  });
});

describe("正常な流れ", () => {
  it("段階が prepare → extract → generate → render → done の順に書かれる", async () => {
    const h = makeHarness();
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "done" });
    expect(h.stages()).toEqual(["prepare", "extract", "generate", "render", "done"]);
    expect(h.states.get(TAB)).toMatchObject({ status: "done" });
  });

  it("段階の開始時刻も、注入した時計（deps.now）から読む（Date.now を直接読まない。#120）", async () => {
    let clock = 1_000;
    const dateNow = vi.spyOn(Date, "now");
    const h = makeHarness({ now: () => (clock += 100) });
    await h.coordinator.startJob(TAB);
    const loading = h.writes.map(({ state }) => state).filter((state) => state.status === "loading");
    expect(loading.map((state) => [state.startedAt, state.stageStartedAt])).toEqual([
      [1_100, 1_200],
      [1_100, 1_300],
      [1_100, 1_400],
      [1_100, 1_500],
    ]);
    expect(dateNow).not.toHaveBeenCalled();
    dateNow.mockRestore();
  });

  it("時計を固定すると、全体の開始と段階の開始が、どの段階でも、その時刻になる", async () => {
    const h = makeHarness({ now: () => 1_000 });
    await h.coordinator.startJob(TAB);
    for (const { state } of h.writes) {
      if (state.status === "loading") expect([state.startedAt, state.stageStartedAt]).toEqual([1_000, 1_000]);
    }
  });

  it("モデル・API キー・本文・中止の信号を、生成に渡す", async () => {
    const h = makeHarness();
    await h.coordinator.startJob(TAB);
    const options = h.deps.generateArtifact.mock.calls[0]![0];
    expect(options).toMatchObject({ apiKey: API_KEY, model: "gemini-test-model" });
    expect(options.page.text).toBe("あ".repeat(150));
    expect(options.signal?.aborted).toBe(false);
  });

  it("一括の表示（単位を切り出せなかった）は、RENDER に、処理の識別子を付けて送る", async () => {
    const h = makeHarness();
    await h.coordinator.startJob(TAB);
    expect(h.sent.map((message) => message.request)).toEqual([
      { type: "EXTRACT" },
      { type: "RENDER", html: "<p>ok</p>", streamId: `${TAB}-s1` },
    ]);
  });

  it("逐次の表示は、RENDER_START → RENDER_CHUNK → RENDER_END の順に、同じ識別子で送る", async () => {
    const h = makeHarness({
      generateArtifact: async (options) => {
        await options.onUnit?.("<main><section>1</section>", 0);
        await options.onUnit?.("<section>2</section>", 1);
        return { streamed: true, tail: "</main>", truncated: true };
      },
    });
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "done" });
    expect(h.sent.slice(1).map((message) => message.request)).toEqual([
      { type: "RENDER_START", streamId: `${TAB}-s1`, html: "<main><section>1</section>" },
      { type: "RENDER_CHUNK", streamId: `${TAB}-s1`, html: "<section>2</section>" },
      { type: "RENDER_END", streamId: `${TAB}-s1`, html: "</main>", truncated: true },
    ]);
  });

  it("表示したページの URL を、# 以前だけ、done より先に保存する", async () => {
    const h = makeHarness();
    h.config.tabUrl = `${PAGE_URL}#section-2`;
    await h.coordinator.startJob(TAB);
    expect(h.pageUrls.get(TAB)).toBe(PAGE_URL);
    const saveOrder = h.deps.savePageUrl.mock.invocationCallOrder[0]!;
    const doneWrite = h.deps.setJobState.mock.calls.findIndex(([, state]) => state.status === "done");
    expect(saveOrder).toBeLessThan(h.deps.setJobState.mock.invocationCallOrder[doneWrite]!);
  });

  it("URL を保存した直後に失敗しても、エラー状態に URL を残さない", async () => {
    const h = makeHarness();
    h.deps.savePageUrl.mockImplementationOnce(async (tabId, url) => {
      h.pageUrls.set(tabId, url);
      throw new Error("保存に失敗");
    });
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "error" });
    expect(h.pageUrls.has(TAB)).toBe(false);
  });

  it("再実行の準備で前回の URL を消し、次の URL の保存中に中止しても残さない", async () => {
    const h = makeHarness();
    await h.coordinator.startJob(TAB);
    expect(h.pageUrls.get(TAB)).toBe(PAGE_URL);
    const saving = gate();
    const finish = gate();
    h.deps.savePageUrl.mockImplementationOnce(async (tabId, url) => {
      saving.open();
      await finish.promise;
      h.pageUrls.set(tabId, url);
    });
    const next = h.coordinator.startJob(TAB);
    await saving.promise;
    expect(h.pageUrls.has(TAB)).toBe(false);
    const cancel = h.coordinator.cancelJob(TAB);
    finish.open();
    await Promise.all([next, cancel]);
    expect(h.pageUrls.has(TAB)).toBe(false);
  });

  it("タブごとに独立している（別のタブの処理は、互いの状態を壊さない）", async () => {
    const h = makeHarness();
    await Promise.all([h.coordinator.startJob(1), h.coordinator.startJob(2)]);
    expect(h.states.get(1)).toMatchObject({ status: "done" });
    expect(h.states.get(2)).toMatchObject({ status: "done" });
    expect(h.sent.filter((message) => message.request.type === "RENDER").map((message) => message.tabId).sort((a, b) => a - b)).toEqual([
      1, 2,
    ]);
  });

  it("別の coordinator は、状態を共有しない（実行中の処理も、世代番号も、別）", async () => {
    const stop = gate();
    const a = makeHarness({ generateArtifact: async () => (await stop.promise, { streamed: false as const, html: "a" }) });
    const b = makeHarness();
    const running = a.coordinator.startJob(TAB);
    await vi.waitFor(() => expect(a.stages()).toContain("generate"));
    expect(await b.coordinator.startJob(TAB)).toMatchObject({ status: "done" }); // a の実行中に、影響されない
    stop.open();
    expect(await running).toMatchObject({ status: "done" });
  });
});

describe("前提条件", () => {
  it("同意がなければ、NO_CONSENT を返し、状態として残さない（前回のエラーも消す）", async () => {
    const h = makeHarness();
    h.config.consent = false;
    h.states.set(TAB, { status: "error", code: "UNKNOWN", message: "前回の失敗" });
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "error", code: "NO_CONSENT" });
    expect(h.states.has(TAB)).toBe(false);
    expect(h.deps.getApiKey).not.toHaveBeenCalled();
    expect(h.deps.generateArtifact).not.toHaveBeenCalled();
  });

  it("API キーがなければ、NO_API_KEY を返し、状態として残さない", async () => {
    const h = makeHarness();
    h.config.apiKey = null;
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "error", code: "NO_API_KEY" });
    expect(h.states.has(TAB)).toBe(false);
    expect(h.deps.injectContentScript).not.toHaveBeenCalled();
  });

  it("対応しないページ（chrome:// など）は、UNSUPPORTED_PAGE を、状態として残す。注入も生成もしない", async () => {
    const h = makeHarness();
    h.config.tabUrl = "chrome://extensions/";
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "error", code: "UNSUPPORTED_PAGE" });
    expect(h.states.get(TAB)).toMatchObject({ status: "error", code: "UNSUPPORTED_PAGE" });
    expect(h.deps.injectContentScript).not.toHaveBeenCalled();
    expect(h.deps.generateArtifact).not.toHaveBeenCalled();
  });

  it("タブの URL が取れなければ（タブがない）、UNSUPPORTED_PAGE", async () => {
    const h = makeHarness();
    h.config.tabUrl = undefined;
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "error", code: "UNSUPPORTED_PAGE" });
  });
});

describe("失敗（元のページを壊さない）", () => {
  it("コンテンツスクリプトを注入できなければ、UNSUPPORTED_PAGE", async () => {
    const h = makeHarness({
      injectContentScript: async () => {
        throw new Error("Cannot access");
      },
    });
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "error", code: "UNSUPPORTED_PAGE" });
    expect(h.deps.generateArtifact).not.toHaveBeenCalled();
  });

  it("本文の抽出で、通信が失敗したら・失敗の応答が来たら、EXTRACT_FAILED", async () => {
    const rejected = makeHarness({
      sendToTab: async () => {
        throw new Error("Receiving end does not exist");
      },
    });
    expect(await rejected.coordinator.startJob(TAB)).toMatchObject({ status: "error", code: "EXTRACT_FAILED" });

    const failed = makeHarness({ sendToTab: async () => ({ ok: false, message: "読めません" }) });
    expect(await failed.coordinator.startJob(TAB)).toMatchObject({ status: "error", code: "EXTRACT_FAILED" });
  });

  it("本文が短ければ（100 字未満）、EMPTY_PAGE。生成へ進まない", async () => {
    const h = makeHarness();
    h.config.extractText = "あ".repeat(99);
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "error", code: "EMPTY_PAGE" });
    expect(h.deps.generateArtifact).not.toHaveBeenCalled();
  });

  it("本文がちょうど 100 字なら、図解へ進む（境界）", async () => {
    const h = makeHarness();
    h.config.extractText = "あ".repeat(100);
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "done" });
  });

  it("抽出結果の URL が対象外（javascript: など）なら、生成へ進まない（応答を再検証する）", async () => {
    const h = makeHarness();
    h.config.extractUrl = "javascript:alert(1)";
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "error", code: "UNSUPPORTED_PAGE" });
    expect(h.deps.generateArtifact).not.toHaveBeenCalled();
  });

  it("生成の失敗は、状態のエラーにする。メッセージに混ざった API キーは伏せる。表示を出していなければ、RESTORE は送らない", async () => {
    const h = makeHarness({
      generateArtifact: async () => {
        throw new GeminiError("API_ERROR", `HTTP 400: bad ${API_KEY}`);
      },
    });
    const state = await h.coordinator.startJob(TAB);
    expect(state).toMatchObject({ status: "error", code: "API_ERROR" });
    expect(JSON.stringify(state)).not.toContain(API_KEY);
    expect(JSON.stringify(h.states.get(TAB))).not.toContain(API_KEY);
    expect(h.types()).not.toContain("RESTORE");
  });

  it("生成時に文字列化できない値が投げられても、loading をエラー状態で上書きする", async () => {
    const h = makeHarness({
      generateArtifact: async () => {
        throw Object.create(null);
      },
    });
    const state = await h.coordinator.startJob(TAB);
    expect(state).toMatchObject({ status: "error", code: "UNKNOWN" });
    expect(h.states.get(TAB)).toEqual(state);
  });

  it("予期しない例外は、UNKNOWN にする", async () => {
    const h = makeHarness({
      generateArtifact: async () => {
        throw new TypeError("boom");
      },
    });
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "error", code: "UNKNOWN" });
  });

  it("一括の表示が失敗したら、RENDER_FAILED。出しかけた表示を、識別子つきで取り除く", async () => {
    const h = makeHarness({
      sendToTab: async (tabId, request) => {
        h.sent.push({ tabId, request });
        if (request.type === "EXTRACT") {
          return { ok: true, page: { title: "題", url: PAGE_URL, text: "あ".repeat(150), truncated: false } };
        }
        if (request.type === "RENDER") return { ok: false, message: "CSP" };
        return { ok: true };
      },
    });
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "error", code: "RENDER_FAILED" });
    expect(h.sent.filter((message) => message.request.type === "RESTORE").map((message) => message.request)).toEqual([
      { type: "RESTORE", streamId: `${TAB}-s1` },
      { type: "RESTORE", streamId: `${TAB}-s1` },
    ]);
  });

  it("逐次の表示の途中で、生成が失敗したら、重ねた表示を取り除いて、エラーにする（届いた分を残さない）", async () => {
    const h = makeHarness({
      generateArtifact: async (options) => {
        await options.onUnit?.("<main><section>1</section>", 0);
        await tick(); // 送信（RENDER_START）が進む
        throw new GeminiError("API_ERROR", "通信が途切れました。");
      },
    });
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "error", code: "API_ERROR" });
    expect(h.types()).toContain("RENDER_START");
    expect(h.sent.at(-1)?.request).toEqual({ type: "RESTORE", streamId: `${TAB}-s1` });
    expect(h.states.get(TAB)).toMatchObject({ status: "error", code: "API_ERROR" });
  });
});

describe("二重開始・中止", () => {
  it("実行中に、もう一度始めても、二重には始めない（最初の状態を返す）", async () => {
    const stop = gate();
    const h = makeHarness({ generateArtifact: async () => (await stop.promise, { streamed: false as const, html: "x" }) });
    const first = h.coordinator.startJob(TAB);
    const second = await h.coordinator.startJob(TAB);
    expect(second).toMatchObject({ status: "loading", stage: "prepare" });
    await vi.waitFor(() => expect(h.stages()).toContain("generate"));
    stop.open();
    expect(await first).toMatchObject({ status: "done" });
    expect(h.deps.generateArtifact).toHaveBeenCalledTimes(1);
  });

  it("「中止」は、通信を打ち切り、待機に戻す。元のページには、何もしない（表示を出していないので RESTORE も送らない）", async () => {
    const h = makeHarness({ generateArtifact: hangUntilAborted });
    const running = h.coordinator.startJob(TAB);
    await vi.waitFor(() => expect(h.stages()).toContain("generate"));
    const signal = h.deps.generateArtifact.mock.calls[0]![0].signal;

    expect(await h.coordinator.cancelJob(TAB)).toEqual({ status: "idle" });
    expect(signal?.aborted).toBe(true);
    expect(await running).toEqual({ status: "idle" }); // 中止された処理自身は、エラーを書かない
    expect(h.states.has(TAB)).toBe(false);
    expect(h.types()).not.toContain("RESTORE");
  });

  it("中止された処理が、遅れて成功しても、状態を書かない（done で上書きしない）", async () => {
    const late = gate();
    const h = makeHarness({
      generateArtifact: async () => (await late.promise, { streamed: false as const, html: "<p>late</p>" }),
    });
    const running = h.coordinator.startJob(TAB);
    await vi.waitFor(() => expect(h.stages()).toContain("generate"));

    await h.coordinator.cancelJob(TAB);
    late.open(); // 打ち切れない処理が、中止の後に成功する
    expect(await running).toEqual({ status: "idle" });
    expect(h.states.has(TAB)).toBe(false);
    expect(h.stages()).not.toContain("done");
    expect(h.types()).not.toContain("RENDER"); // 表示もしない
  });

  it("中止の直後に再実行しても、古い処理が、新しい処理の状態を壊さない", async () => {
    const h = makeHarness();
    h.deps.generateArtifact.mockImplementationOnce(hangUntilAborted);
    const first = h.coordinator.startJob(TAB);
    await vi.waitFor(() => expect(h.stages()).toContain("generate"));

    const cancel = h.coordinator.cancelJob(TAB);
    const second = h.coordinator.startJob(TAB);
    expect(await cancel).toEqual({ status: "idle" });
    expect(await first).toEqual({ status: "idle" });
    expect(await second).toMatchObject({ status: "done" });
    expect(h.states.get(TAB)).toMatchObject({ status: "done" });
  });

  it("一括表示の RENDER 待機中に中止→再実行しても、遅れて完了した古い表示を streamId つき RESTORE で取り除き、後続の表示を壊さない（#110）", async () => {
    const firstRender = gate();
    const secondGenerate = gate();
    // コンテンツスクリプト側（overlay.ts）の streamId 照合を模して、ページ上の表示の残留と破壊を確かめる。
    let shownOverlay: string | null = null;
    const h = makeHarness({
      sendToTab: async (tabId, request) => {
        h.sent.push({ tabId, request });
        if (request.type === "EXTRACT") {
          return { ok: true, page: { title: "題", url: PAGE_URL, text: "あ".repeat(150), truncated: false } };
        }
        if (request.type === "RENDER") {
          if (request.streamId === `${TAB}-s1`) await firstRender.promise;
          shownOverlay = request.streamId ?? null;
          return { ok: true };
        }
        if (request.type === "RESTORE") {
          if (request.streamId === undefined || shownOverlay === request.streamId) shownOverlay = null;
          return { ok: true };
        }
        return { ok: true };
      },
    });
    h.deps.generateArtifact
      .mockImplementationOnce(async () => ({ streamed: false, html: "<p>first</p>" }))
      .mockImplementationOnce(async () => {
        await secondGenerate.promise;
        return { streamed: false, html: "<p>second</p>" };
      });

    const first = h.coordinator.startJob(TAB);
    await vi.waitFor(() => expect(h.types()).toContain("RENDER"));

    // 1 回目の RENDER（viewer 接続待ち）の間に、中止 → 再実行（2 回目は生成中）
    expect(await h.coordinator.cancelJob(TAB)).toEqual({ status: "idle" });
    const second = h.coordinator.startJob(TAB);
    await vi.waitFor(() => expect(h.deps.generateArtifact).toHaveBeenCalledTimes(2));

    // 遅れて 1 回目の RENDER が完了しても、1 回目の streamId つき RESTORE が送られ、表示が残留しない
    firstRender.open();
    expect(await first).toEqual({ status: "idle" });
    const restores = h.sent.filter((message) => message.request.type === "RESTORE").map((message) => message.request);
    expect(restores.length).toBeGreaterThan(0);
    expect(restores.every((request) => request.type === "RESTORE" && request.streamId === `${TAB}-s1`)).toBe(true);
    expect(shownOverlay).toBeNull();

    // 後続 2 回目はそのまま完了し、自分の表示と状態を保つ
    secondGenerate.open();
    expect(await second).toEqual({ status: "done", streamId: `${TAB}-s2` });
    expect(h.states.get(TAB)).toEqual({ status: "done", streamId: `${TAB}-s2` });
    expect(shownOverlay).toBe(`${TAB}-s2`);
  });

  it("一括表示の RENDER 待機中に中止→再実行し、後続が先に表示を終えても、古い処理の RESTORE は後続の表示を壊さない（#110）", async () => {
    const firstRender = gate();
    let shownOverlay: string | null = null;
    const h = makeHarness({
      sendToTab: async (tabId, request) => {
        h.sent.push({ tabId, request });
        if (request.type === "EXTRACT") {
          return { ok: true, page: { title: "題", url: PAGE_URL, text: "あ".repeat(150), truncated: false } };
        }
        if (request.type === "RENDER") {
          if (request.streamId === `${TAB}-s1`) {
            await firstRender.promise;
            // 実機（overlay.ts）と同様に、後続の表示で置き換えられて失敗する経路
            return { ok: false, message: "表示が別の処理に置き換えられました。" };
          }
          shownOverlay = request.streamId ?? null;
          return { ok: true };
        }
        if (request.type === "RESTORE") {
          if (request.streamId === undefined || shownOverlay === request.streamId) shownOverlay = null;
          return { ok: true };
        }
        return { ok: true };
      },
    });

    const first = h.coordinator.startJob(TAB);
    await vi.waitFor(() => expect(h.types()).toContain("RENDER"));

    expect(await h.coordinator.cancelJob(TAB)).toEqual({ status: "idle" });
    expect(await h.coordinator.startJob(TAB)).toEqual({ status: "done", streamId: `${TAB}-s2` });
    expect(shownOverlay).toBe(`${TAB}-s2`);

    firstRender.open();
    expect(await first).toEqual({ status: "idle" });
    const restores = h.sent.filter((message) => message.request.type === "RESTORE").map((message) => message.request);
    expect(restores.length).toBeGreaterThan(0);
    expect(restores.every((request) => request.type === "RESTORE" && request.streamId === `${TAB}-s1`)).toBe(true);
    expect(shownOverlay).toBe(`${TAB}-s2`);
    expect(h.states.get(TAB)).toEqual({ status: "done", streamId: `${TAB}-s2` });
  });

  it("一括表示の RENDER 待機中に中止→再実行し、後続が表示前に失敗しても、古い表示を取り除き後続のエラー状態を保つ（#110）", async () => {
    const firstRender = gate();
    let shownOverlay: string | null = null;
    const h = makeHarness({
      sendToTab: async (tabId, request) => {
        h.sent.push({ tabId, request });
        if (request.type === "EXTRACT") {
          return { ok: true, page: { title: "題", url: PAGE_URL, text: "あ".repeat(150), truncated: false } };
        }
        if (request.type === "RENDER") {
          if (request.streamId === `${TAB}-s1`) await firstRender.promise;
          shownOverlay = request.streamId ?? null;
          return { ok: true };
        }
        if (request.type === "RESTORE") {
          if (request.streamId === undefined || shownOverlay === request.streamId) shownOverlay = null;
          return { ok: true };
        }
        return { ok: true };
      },
    });
    h.deps.generateArtifact
      .mockImplementationOnce(async () => ({ streamed: false, html: "<p>first</p>" }))
      .mockImplementationOnce(async () => {
        throw new GeminiError("API_ERROR", "後続の失敗");
      });

    const first = h.coordinator.startJob(TAB);
    await vi.waitFor(() => expect(h.types()).toContain("RENDER"));

    expect(await h.coordinator.cancelJob(TAB)).toEqual({ status: "idle" });
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "error", code: "API_ERROR" });

    firstRender.open();
    expect(await first).toEqual({ status: "idle" });
    expect(shownOverlay).toBeNull();
    expect(h.states.get(TAB)).toMatchObject({ status: "error", code: "API_ERROR" });
  });

  it("止まったサービスワーカーが残した「処理中」（孤立）は、待たずに新しく始め、書きかけの表示を取り除く", async () => {
    const h = makeHarness();
    h.states.set(TAB, { status: "loading", stage: "render", startedAt: 1, stageStartedAt: 1 });
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "done" });
    expect(h.sent[0]?.request).toEqual({ type: "RESTORE", immediate: true });
  });

  it.each(["cancelJob", "getState"] as const)("%s が孤立状態を消す間に再実行しても、抽出前に表示を一度だけ取り除く（#228）", async (operation) => {
    const h = makeHarness();
    h.states.set(TAB, { status: "loading", stage: "render", startedAt: 1, stageStartedAt: 1 });
    h.config.extractText = "";
    const saving = gate();
    const finish = gate();
    h.deps.setJobState.mockImplementationOnce(async (tabId, state) => {
      h.states.set(tabId, state);
      saving.open();
      await finish.promise;
    });

    const cleanup = h.coordinator[operation](TAB);
    await saving.promise;
    const next = h.coordinator.startJob(TAB);
    finish.open();
    expect(await cleanup).toEqual({ status: "idle" });
    expect(await next).toMatchObject({ status: "error", code: "EMPTY_PAGE" });
    expect(h.types()).toEqual(["RESTORE", "EXTRACT"]);
    expect(h.sent[0]?.request).toEqual({ type: "RESTORE", immediate: true });
  });

  it("孤立した「処理中」でも、まだ表示を出していない段階（prepare・extract）は、RESTORE を送らない", async () => {
    const h = makeHarness();
    h.states.set(TAB, { status: "loading", stage: "extract", startedAt: 1, stageStartedAt: 1 });
    await h.coordinator.startJob(TAB);
    expect(h.sent[0]?.request).toEqual({ type: "EXTRACT" });
  });

  it("孤立した「処理中」を「中止」すると、書きかけの表示を取り除く。実行中の処理があるときは、余計な RESTORE を送らない", async () => {
    const orphan = makeHarness();
    orphan.states.set(TAB, { status: "loading", stage: "generate", startedAt: 1, stageStartedAt: 1 });
    expect(await orphan.coordinator.cancelJob(TAB)).toEqual({ status: "idle" });
    expect(orphan.states.has(TAB)).toBe(false);
    expect(orphan.sent.map((message) => message.request)).toEqual([{ type: "RESTORE", immediate: true }]);

    const live = makeHarness({ generateArtifact: hangUntilAborted });
    const running = live.coordinator.startJob(TAB);
    await vi.waitFor(() => expect(live.stages()).toContain("generate"));
    await live.coordinator.cancelJob(TAB);
    await running;
    expect(live.types()).not.toContain("RESTORE");
  });

  it("処理が done で終わった後の「中止」は、何もしない（状態を待機にせず、表示も残す。#91）", async () => {
    const h = makeHarness();
    const done = await h.coordinator.startJob(TAB);
    expect(done).toMatchObject({ status: "done" });
    const sentBefore = h.sent.length;

    expect(await h.coordinator.cancelJob(TAB)).toEqual(done);
    expect(h.states.get(TAB)).toEqual(done);
    expect(h.sent.length).toBe(sentBefore); // RESTORE も送らない（表示は、ポップアップの「元の表示に戻す」で消せる）

    // サービスワーカーの再起動の後でも同じ（保存された done を、そのまま返す）
    expect(await h.restart().cancelJob(TAB)).toEqual(done);
    expect(h.states.get(TAB)).toEqual(done);
    expect(h.pageUrls.get(TAB)).toBe(PAGE_URL);
  });

  it("「元の表示に戻す」（restoreJob）は、RESTORE を送り、待機に戻す。ページへ届かなくても、状態は戻す", async () => {
    const h = makeHarness();
    await h.coordinator.startJob(TAB);
    expect(await h.coordinator.restoreJob(TAB)).toEqual({ status: "idle" });
    expect(h.sent.at(-1)?.request).toEqual({ type: "RESTORE" });
    expect(h.states.has(TAB)).toBe(false);
    expect(h.pageUrls.has(TAB)).toBe(false);

    const unreachable = makeHarness({
      sendToTab: async (_tabId, request) => {
        if (request.type === "RESTORE") throw new Error("Receiving end does not exist");
        if (request.type === "EXTRACT") {
          return { ok: true, page: { title: "題", url: PAGE_URL, text: "あ".repeat(150), truncated: false } };
        }
        return { ok: true };
      },
    });
    await unreachable.coordinator.startJob(TAB);
    expect(await unreachable.coordinator.restoreJob(TAB)).toEqual({ status: "idle" });
    expect(unreachable.states.has(TAB)).toBe(false);
  });
});

describe("getState（ポップアップの GET_STATE。#90）", () => {
  it("保存された状態を、そのまま返す（待機・完了・エラー）", async () => {
    const h = makeHarness();
    expect(await h.coordinator.getState(TAB)).toEqual({ status: "idle" });
    const done = await h.coordinator.startJob(TAB);
    expect(await h.coordinator.getState(TAB)).toEqual(done);
    const error: JobState = { status: "error", code: "API_ERROR", message: "失敗" };
    h.states.set(TAB, error);
    expect(await h.coordinator.getState(TAB)).toEqual(error);
  });

  it("実行中の処理があれば、「処理中」をそのまま返す", async () => {
    const h = makeHarness({ generateArtifact: hangUntilAborted });
    const running = h.coordinator.startJob(TAB);
    await vi.waitFor(() => expect(h.stages()).toContain("generate"));
    expect(await h.coordinator.getState(TAB)).toMatchObject({ status: "loading", stage: "generate" });
    expect(h.states.get(TAB)).toMatchObject({ status: "loading" });
    await h.coordinator.cancelJob(TAB);
    await running;
  });

  it("実行中の処理がないのに「処理中」（止まったサービスワーカーの孤立状態）なら、loading を返さず待機に戻し、書きかけの表示を取り除く", async () => {
    const h = makeHarness({ generateArtifact: hangUntilAborted });
    const running = h.coordinator.startJob(TAB);
    await vi.waitFor(() => expect(h.stages()).toContain("generate"));
    const sentBefore = h.sent.length;

    // サービスワーカーが止まって、新しく起動した（実行中の処理は失われ、保存された状態は loading のまま）
    const restarted = h.restart();
    expect(await restarted.getState(TAB)).toEqual({ status: "idle" });
    expect(h.states.has(TAB)).toBe(false);
    expect(h.sent.slice(sentBefore).map((message) => message.request)).toEqual([{ type: "RESTORE", immediate: true }]);
    await h.coordinator.cancelJob(TAB);
    await running;
  });

  it("孤立した「処理中」が、まだ表示を出していない段階（prepare・extract）なら、待機に戻すだけで RESTORE は送らない", async () => {
    const h = makeHarness();
    h.states.set(TAB, { status: "loading", stage: "extract", startedAt: 1, stageStartedAt: 1 });
    expect(await h.coordinator.getState(TAB)).toEqual({ status: "idle" });
    expect(h.states.has(TAB)).toBe(false);
    expect(h.sent).toEqual([]);
  });
});

describe("handleOverlayClosed（ページ上の「元の表示に戻す」）", () => {
  it.each([false, true])("完了後は古い通知と識別子なしの通知を無視し、現在の閉鎖だけを反映する（再起動=%s）", async (restart) => {
    const h = makeHarness();
    await h.coordinator.startJob(TAB);
    await h.coordinator.handleOverlayClosed(TAB, `${TAB}-s1`);
    await h.coordinator.startJob(TAB);
    const current = h.states.get(TAB);
    expect(current).toEqual({ status: "done", streamId: `${TAB}-s2` });
    const coordinator = restart ? h.restart() : h.coordinator;
    const writeCount = h.writes.length;
    await coordinator.handleOverlayClosed(TAB, `${TAB}-s1`);
    await coordinator.handleOverlayClosed(TAB);
    expect(h.states.get(TAB)).toEqual(current);
    expect(h.writes).toHaveLength(writeCount);
    expect(h.pageUrls.get(TAB)).toBe(PAGE_URL);
    await coordinator.handleOverlayClosed(TAB, `${TAB}-s2`);
    expect(h.states.has(TAB)).toBe(false);
    expect(h.pageUrls.has(TAB)).toBe(false);
  });

  it("閉鎖通知が完了状態を読み込む間に始まった新しい処理を打ち切らない", async () => {
    const read = gate();
    const h = makeHarness();
    await h.coordinator.startJob(TAB);
    const state = h.states.get(TAB)!;
    const original = h.deps.getJobState;
    h.deps.getJobState = async (_tabId) => {
      h.deps.getJobState = original;
      await read.promise;
      return state;
    };
    const closing = h.coordinator.handleOverlayClosed(TAB, `${TAB}-s1`);
    await tick();
    const next = h.coordinator.startJob(TAB);
    read.open();
    await closing;
    expect(await next).toEqual({ status: "done", streamId: `${TAB}-s2` });
    expect(h.pageUrls.get(TAB)).toBe(PAGE_URL);
  });

  it("識別子を持たない旧版の完了状態も閉じられる", async () => {
    const h = makeHarness();
    h.states.set(TAB, { status: "done" });
    await h.restart().handleOverlayClosed(TAB, "legacy");
    expect(h.states.has(TAB)).toBe(false);
  });

  it("表示済みの処理が閉じられたら、待機に戻す", async () => {
    const h = makeHarness();
    await h.coordinator.startJob(TAB);
    await h.coordinator.handleOverlayClosed(TAB, `${TAB}-s1`);
    expect(h.states.has(TAB)).toBe(false);
  });

  it.each([false, true])("表示の途中で失敗した処理の、遅れて届いた通知は、エラーを消さない（#112。再起動=%s）", async (restart) => {
    const h = makeHarness({
      generateArtifact: async (options) => {
        await options.onUnit?.("<section>1</section>", 0);
        throw new GeminiError("API_ERROR", "失敗");
      },
    });
    const failed = await h.coordinator.startJob(TAB);
    expect(failed).toMatchObject({ status: "error", code: "API_ERROR" });
    expect(h.types()).toContain("RENDER_START");
    const coordinator = restart ? h.restart() : h.coordinator;
    const writeCount = h.writes.length;
    await coordinator.handleOverlayClosed(TAB, `${TAB}-s1`);
    await coordinator.handleOverlayClosed(TAB);
    expect(h.states.get(TAB)).toEqual(failed);
    expect(h.writes).toHaveLength(writeCount);
  });

  it.each<[string, JobState]>([
    ["待機", { status: "idle" }],
    ["孤立した準備中", { status: "loading", stage: "prepare", startedAt: 1, stageStartedAt: 1 }],
    ["孤立した抽出中", { status: "loading", stage: "extract", startedAt: 1, stageStartedAt: 1 }],
  ])("対応するオーバーレイがない状態（%s）には、通知が届いても何も書かない（#112）", async (_label, state) => {
    const h = makeHarness();
    h.states.set(TAB, state);
    await h.coordinator.handleOverlayClosed(TAB, `${TAB}-s1`);
    expect(h.states.get(TAB)).toEqual(state);
    expect(h.writes).toEqual([]);
  });

  it.each(["generate", "render"] as const)("書きかけの表示がありうる孤立状態（%s）は、閉じられたら待機に戻す", async (stage) => {
    const h = makeHarness();
    h.states.set(TAB, { status: "loading", stage, startedAt: 1, stageStartedAt: 1 });
    await h.coordinator.handleOverlayClosed(TAB, `${TAB}-s1`);
    expect(h.states.has(TAB)).toBe(false);
  });

  it("実行中の処理と、識別子が違う通知（古い処理の通知）は、無視する。新しい処理を壊さない", async () => {
    const stop = gate();
    const h = makeHarness({ generateArtifact: async () => (await stop.promise, { streamed: false as const, html: "x" }) });
    const running = h.coordinator.startJob(TAB);
    await vi.waitFor(() => expect(h.stages()).toContain("generate"));

    await h.coordinator.handleOverlayClosed(TAB, "1-old");
    expect(h.states.get(TAB)).toMatchObject({ status: "loading", stage: "generate" });
    stop.open();
    expect(await running).toMatchObject({ status: "done" });
  });

  it("実行中の処理と識別子が一致すれば、その処理を打ち切り、待機に戻す", async () => {
    const h = makeHarness({ generateArtifact: hangUntilAborted });
    const running = h.coordinator.startJob(TAB);
    await vi.waitFor(() => expect(h.stages()).toContain("generate"));

    await h.coordinator.handleOverlayClosed(TAB, `${TAB}-s1`);
    expect(await running).toEqual({ status: "idle" });
    expect(h.states.has(TAB)).toBe(false);
  });

  it("識別子がない通知は、表示を出し始めた処理のときだけ、有効", async () => {
    const stop = gate();
    const h = makeHarness({ generateArtifact: async () => (await stop.promise, { streamed: false as const, html: "x" }) });
    const running = h.coordinator.startJob(TAB);
    await vi.waitFor(() => expect(h.stages()).toContain("generate"));
    await h.coordinator.handleOverlayClosed(TAB); // まだ表示を出していない（render: none）
    expect(h.states.get(TAB)).toMatchObject({ status: "loading" });
    stop.open();
    await running;
  });
});

describe("表示の closed の応答だけで終了に気づいた場合（#327）", () => {
  const generateTwoUnits: JobDeps["generateArtifact"] = async (options) => {
    await options.onUnit?.("<main><section>1</section>", 0);
    await options.onUnit?.("<section>2</section>", 1);
    return { streamed: true, tail: "</main>", truncated: false };
  };
  // OVERLAY_CLOSED は届かず、指定の依頼の応答だけが closed になる表示先。
  const closedOn = (type: string, before?: () => Promise<unknown>): JobDeps["sendToTab"] => async (_tabId, request) => {
    if (request.type === "EXTRACT") {
      return { ok: true, page: { title: "題", url: PAGE_URL, text: "あ".repeat(150), truncated: false } };
    }
    if (request.type !== type) return { ok: true };
    await before?.();
    return { ok: true, closed: true };
  };

  it.each(["RENDER_CHUNK", "RENDER_END"])("%s の応答が closed なら、GET_STATE を待たずに待機を保存する", async (type) => {
    const h = makeHarness({ generateArtifact: generateTwoUnits, sendToTab: closedOn(type) });

    expect(await h.coordinator.startJob(TAB)).toEqual({ status: "idle" });

    expect(h.writes.at(-1)?.state).toEqual({ status: "idle" });
    expect(h.states.has(TAB)).toBe(false);
    // 遅れて届いた終了通知は、何も書かない。
    const count = h.writes.length;
    await h.coordinator.handleOverlayClosed(TAB, `${TAB}-s1`);
    expect(h.writes).toHaveLength(count);
  });

  it("closed の応答の前にタブが閉じられたら、閉じたタブの状態を作り直さない", async () => {
    let writesAtRemoval = -1;
    const h = makeHarness({
      generateArtifact: generateTwoUnits,
      sendToTab: closedOn("RENDER_END", async () => {
        await h.coordinator.handleTabRemoved(TAB);
        writesAtRemoval = h.writes.length;
      }),
    });

    await h.coordinator.startJob(TAB);

    expect(writesAtRemoval).toBeGreaterThanOrEqual(0);
    expect(h.writes).toHaveLength(writesAtRemoval);
    expect(h.states.has(TAB)).toBe(false);
  });
});

describe("タブの閉鎖", () => {
  it("閉じたら、実行中の処理を打ち切り、状態とページ URL の記録を消す", async () => {
    const h = makeHarness({ generateArtifact: hangUntilAborted });
    h.pageUrls.set(TAB, PAGE_URL);
    const running = h.coordinator.startJob(TAB);
    await vi.waitFor(() => expect(h.stages()).toContain("generate"));

    await h.coordinator.handleTabRemoved(TAB);
    expect(await running).toEqual({ status: "idle" });
    expect(h.states.has(TAB)).toBe(false);
    expect(h.pageUrls.has(TAB)).toBe(false);
  });

  it("閉じた後に、打ち切れない処理が遅れて終わっても、孤立した状態を作り直さない", async () => {
    const late = gate();
    const h = makeHarness({
      generateArtifact: async () => (await late.promise, { streamed: false as const, html: "<p>late</p>" }),
    });
    const running = h.coordinator.startJob(TAB);
    await vi.waitFor(() => expect(h.stages()).toContain("generate"));
    await h.coordinator.handleTabRemoved(TAB);

    late.open();
    await running;
    expect(h.states.has(TAB)).toBe(false);
    expect(h.pageUrls.has(TAB)).toBe(false);
  });

  it("閉じたタブの ID が再利用されても、新しい処理は、普通に始められる", async () => {
    const h = makeHarness();
    await h.coordinator.handleTabRemoved(TAB);
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "done" });
  });
});

describe("handleTabUpdated（ページの移動・読み込み）", () => {
  it("別のページへ移動したら、処理を打ち切り、直前の処理の表示だけを取り除いて、待機に戻す", async () => {
    const h = makeHarness();
    await h.coordinator.startJob(TAB);
    await h.coordinator.handleTabUpdated(TAB, { url: "https://example.com/other" });
    expect(h.sent.at(-1)?.request).toEqual({ type: "RESTORE", streamId: `${TAB}-s1`, immediate: true });
    expect(h.states.has(TAB)).toBe(false);
    expect(h.pageUrls.has(TAB)).toBe(false);
  });

  it("# 以前が同じ（同じページ内の移動）なら、状態も表示も維持する", async () => {
    const h = makeHarness();
    await h.coordinator.startJob(TAB);
    const before = h.sent.length;
    await h.coordinator.handleTabUpdated(TAB, { url: `${PAGE_URL}#next` });
    await h.coordinator.handleTabUpdated(TAB, { url: `${PAGE_URL}?q=1` }); // クエリが違えば、別のページ
    expect(h.sent.length).toBe(before + 1);
    expect(h.states.has(TAB)).toBe(false);
  });

  it.each(["#hash", "?q=2", "/next"])("開始直後の URL 通知 %s ではハッシュ移動だけ継続する（#238）", async (suffix) => {
    const h = makeHarness();
    const entered = gate();
    const finish = gate();
    h.deps.getApiKey.mockImplementationOnce(async () => {
      entered.open();
      await finish.promise;
      return h.config.apiKey;
    });
    const running = h.coordinator.startJob(TAB);
    await entered.promise;
    h.config.tabUrl = PAGE_URL + suffix;
    await h.coordinator.handleTabUpdated(TAB, { url: h.config.tabUrl, status: "loading" });
    finish.open();
    if (suffix !== "#hash") {
      expect(await running).toEqual({ status: "idle" });
      expect(h.types()).not.toContain("EXTRACT");
      return;
    }
    expect(await running).toMatchObject({ status: "done" });
    expect(h.types()).not.toContain("RESTORE");
  });

  it("開始時の URL 取得が解決する前に別ページへ移動したら抽出しない", async () => {
    const h = makeHarness();
    const running = h.coordinator.startJob(TAB);
    h.config.tabUrl = PAGE_URL + "/next";
    await h.coordinator.handleTabUpdated(TAB, { url: h.config.tabUrl });
    expect(await running).toEqual({ status: "idle" });
    expect(h.types()).not.toContain("EXTRACT");
  });

  it("同じページ内の #hash 移動だけでは、done を維持する（status: loading が付いても）", async () => {
    const h = makeHarness();
    await h.coordinator.startJob(TAB);
    const before = h.sent.length;
    await h.coordinator.handleTabUpdated(TAB, { url: `${PAGE_URL}#a`, status: "loading" });
    await h.coordinator.handleTabUpdated(TAB, { status: "loading" }); // 同じ URL への replaceState
    expect(h.sent.length).toBe(before);
    expect(h.states.get(TAB)).toMatchObject({ status: "done" });
  });

  it("サービスワーカーの再起動後も、保存したページ URL で、同じページ内の移動か、別のページかを見分ける", async () => {
    const h = makeHarness();
    await h.coordinator.startJob(TAB);

    const restarted = h.restart(); // メモリの記録が失われる
    await restarted.handleTabUpdated(TAB, { url: `${PAGE_URL}#again` });
    expect(h.states.get(TAB)).toMatchObject({ status: "done" }); // 維持

    const restartedAgain = h.restart();
    await restartedAgain.handleTabUpdated(TAB, { url: "https://example.com/elsewhere" });
    expect(h.states.has(TAB)).toBe(false); // 別のページ
    expect(h.pageUrls.has(TAB)).toBe(false);
  });

  it.each([false, true])("送信用 URL のクエリを除いても、遷移判定はクエリを区別する（再起動: %s）", async (restart) => {
    const h = makeHarness();
    const url = `${PAGE_URL}?access_token=dummy-token&view=first`;
    h.config.tabUrl = `${url}#start`;
    h.config.extractUrl = `${url}#start`;
    expect(await h.coordinator.startJob(TAB)).toMatchObject({ status: "done" });
    expect(h.deps.generateArtifact.mock.calls[0]![0].page.url).toBe(PAGE_URL);
    expect(h.pageUrls.get(TAB)).toBe(url);
    const coordinator = restart ? h.restart() : h.coordinator;
    const before = h.sent.length;

    await coordinator.handleTabUpdated(TAB, { url: `${url}#next`, status: "loading" });
    expect(h.states.get(TAB)).toMatchObject({ status: "done" });
    expect(h.sent.length).toBe(before);

    await coordinator.handleTabUpdated(TAB, { url: `${PAGE_URL}?access_token=dummy-token&view=second` });
    expect(h.states.has(TAB)).toBe(false);
    expect(h.sent.at(-1)?.request).toMatchObject({ type: "RESTORE", immediate: true });
  });

  it("前回の URL が分からず、状態も待機なら、取り除くものがないので、何も送らない", async () => {
    const h = makeHarness();
    await h.coordinator.handleTabUpdated(TAB, { url: "https://example.com/x" });
    expect(h.sent).toEqual([]);
  });

  it("url のない loading は、エラーの状態なら待機に戻し、処理中・done は、その場で判断しない", async () => {
    const error = makeHarness();
    error.states.set(TAB, { status: "error", code: "UNKNOWN", message: "x" });
    await error.coordinator.handleTabUpdated(TAB, { status: "loading" });
    expect(error.states.has(TAB)).toBe(false);

    const done = makeHarness();
    await done.coordinator.startJob(TAB);
    await done.coordinator.handleTabUpdated(TAB, { status: "loading" });
    expect(done.states.get(TAB)).toMatchObject({ status: "done" });
  });

  it("complete で、content.js が応答しなければ（読み込み直された）、待機に戻す。応答があれば、維持する", async () => {
    const alive = makeHarness();
    await alive.coordinator.startJob(TAB);
    await alive.coordinator.handleTabUpdated(TAB, { status: "complete" });
    expect(alive.types().at(-1)).toBe("PING");
    expect(alive.states.get(TAB)).toMatchObject({ status: "done" });

    const reloaded = makeHarness();
    await reloaded.coordinator.startJob(TAB);
    reloaded.deps.sendToTab.mockImplementationOnce(async (tabId, request) => {
      reloaded.sent.push({ tabId, request });
      throw new Error("Receiving end does not exist");
    });
    await reloaded.coordinator.handleTabUpdated(TAB, { status: "complete" });
    expect(reloaded.types().at(-1)).toBe("PING");
    expect(reloaded.states.has(TAB)).toBe(false);
  });

  it("注入していない状態（待機・エラー・準備中）では、complete で生存確認をしない（応答がないのが当然）", async () => {
    const idle = makeHarness();
    await idle.coordinator.handleTabUpdated(TAB, { status: "complete" });
    expect(idle.sent).toEqual([]);

    const error = makeHarness();
    error.states.set(TAB, { status: "error", code: "UNSUPPORTED_PAGE", message: "x" });
    await error.coordinator.handleTabUpdated(TAB, { status: "complete" });
    expect(error.sent).toEqual([]);
    expect(error.states.get(TAB)).toMatchObject({ status: "error" });

    const preparing = makeHarness({ injectContentScript: () => new Promise<void>(() => undefined) });
    void preparing.coordinator.startJob(TAB);
    await vi.waitFor(() => expect(preparing.stages()).toContain("prepare"));
    await preparing.coordinator.handleTabUpdated(TAB, { status: "complete" });
    expect(preparing.sent).toEqual([]); // PING を送らない
    expect(preparing.states.get(TAB)).toMatchObject({ status: "loading", stage: "prepare" });
  });

  it("生存確認の間に、新しい処理が始まっていたら、それに任せる（待機に戻さない）", async () => {
    const h = makeHarness();
    await h.coordinator.startJob(TAB);
    const ping = gate();
    h.deps.sendToTab.mockImplementationOnce(async (tabId, request) => {
      h.sent.push({ tabId, request });
      await ping.promise;
      throw new Error("Receiving end does not exist");
    });
    const verifying = h.coordinator.handleTabUpdated(TAB, { status: "complete" });
    await vi.waitFor(() => expect(h.types().at(-1)).toBe("PING"));

    const next = h.coordinator.startJob(TAB); // 確かめている間に、再実行
    ping.open();
    await verifying;
    expect(await next).toMatchObject({ status: "done" });
    expect(h.states.get(TAB)).toMatchObject({ status: "done" });
  });

  it("status: loading の状態読み取り中に新しい処理が始まっても、打ち切らず RESTORE も送らない（#111）", async () => {
    const read = gate();
    const entered = gate();
    const h = makeHarness();
    h.states.set(TAB, { status: "error", code: "UNKNOWN", message: "前回の失敗" });
    const original = h.deps.getJobState;
    h.deps.getJobState = async (tabId) => {
      h.deps.getJobState = original;
      entered.open();
      await read.promise;
      return original(tabId);
    };

    const updating = h.coordinator.handleTabUpdated(TAB, { status: "loading" });
    await entered.promise;
    const next = h.coordinator.startJob(TAB);
    read.open();
    await updating;

    expect(await next).toEqual({ status: "done", streamId: `${TAB}-s1` });
    expect(h.states.get(TAB)).toEqual({ status: "done", streamId: `${TAB}-s1` });
    expect(h.types()).not.toContain("RESTORE");
  });

  it("再起動後の changeInfo.url で loadPageUrl 読み取り中に新しい処理が始まっても、打ち切らず RESTORE も送らない（#111）", async () => {
    const read = gate();
    const entered = gate();
    const h = makeHarness();
    await h.coordinator.startJob(TAB);
    const sentBefore = h.sent.length;

    const restarted = h.restart();
    const nextUrl = "https://example.com/page2";
    h.config.tabUrl = nextUrl;
    h.config.extractUrl = nextUrl;
    const original = h.deps.loadPageUrl;
    h.deps.loadPageUrl = async (tabId) => {
      h.deps.loadPageUrl = original;
      entered.open();
      await read.promise;
      return original(tabId);
    };

    const updating = restarted.handleTabUpdated(TAB, { url: nextUrl });
    await entered.promise;
    const next = restarted.startJob(TAB);
    read.open();
    await updating;

    expect(await next).toEqual({ status: "done", streamId: `${TAB}-s2` });
    expect(h.states.get(TAB)).toEqual({ status: "done", streamId: `${TAB}-s2` });
    expect(h.pageUrls.get(TAB)).toBe(nextUrl);
    expect(h.sent.slice(sentBefore).map((message) => message.request.type)).not.toContain("RESTORE");
  });

  it("再起動後の changeInfo.url で getJobState 読み取り中に新しい処理が始まっても、URL の記憶は更新しつつ中断しない（#111）", async () => {
    const read = gate();
    const entered = gate();
    const storageGate = gate();
    const h = makeHarness();
    await h.coordinator.startJob(TAB);
    const sentBefore = h.sent.length;

    const restarted = h.restart();
    const nextUrl = "https://example.com/page2";
    h.config.tabUrl = nextUrl;
    h.config.extractUrl = nextUrl;
    const originalGet = h.deps.getJobState;
    h.deps.getJobState = async (tabId) => {
      h.deps.getJobState = originalGet;
      entered.open();
      await read.promise;
      return originalGet(tabId);
    };
    const loadPageUrlSpy = vi.fn(h.deps.loadPageUrl);
    h.deps.loadPageUrl = loadPageUrlSpy;
    // startJob が getTabUrl（rememberUrl）へ進む前に止めておき、handleTabUpdated による tabUrls 更新を確かめる
    h.deps.ensureStorageAccess = () => storageGate.promise;

    const updating = restarted.handleTabUpdated(TAB, { url: nextUrl });
    await entered.promise;
    const next = restarted.startJob(TAB);
    read.open();
    await updating;

    // 世代が変わったため loadPageUrl は不要に呼ばず、tabUrls は nextUrl へ更新済みなので同一ページ内の #hash 移動でも中断しない
    expect(loadPageUrlSpy).not.toHaveBeenCalled();
    await restarted.handleTabUpdated(TAB, { url: `${nextUrl}#section` });
    storageGate.open();

    expect(await next).toEqual({ status: "done", streamId: `${TAB}-s2` });
    expect(h.states.get(TAB)).toEqual({ status: "done", streamId: `${TAB}-s2` });
    expect(h.sent.slice(sentBefore).map((message) => message.request.type)).not.toContain("RESTORE");
  });

  it("前回 URL 不明時の changeInfo.url の状態読み取り中に新しい処理が始まっても、打ち切らず RESTORE も送らない（#111）", async () => {
    const read = gate();
    const entered = gate();
    const h = makeHarness();
    h.states.set(TAB, { status: "error", code: "UNKNOWN", message: "前回の失敗" });
    const original = h.deps.getJobState;
    h.deps.getJobState = async (tabId) => {
      h.deps.getJobState = original;
      entered.open();
      await read.promise;
      return original(tabId);
    };

    const nextUrl = "https://example.com/page2";
    h.config.tabUrl = nextUrl;
    h.config.extractUrl = nextUrl;
    const updating = h.coordinator.handleTabUpdated(TAB, { url: nextUrl });
    await entered.promise;
    const next = h.coordinator.startJob(TAB);
    read.open();
    await updating;

    expect(await next).toEqual({ status: "done", streamId: `${TAB}-s1` });
    expect(h.states.get(TAB)).toEqual({ status: "done", streamId: `${TAB}-s1` });
    expect(h.types()).not.toContain("RESTORE");
  });

  it("complete の状態読み取り中に新しい処理が始まっていたら、PING も中断もしない（#111）", async () => {
    const read = gate();
    const entered = gate();
    const injectGate = gate();
    const h = makeHarness();
    await h.coordinator.startJob(TAB);
    const sentBefore = h.sent.length;

    const originalGet = h.deps.getJobState;
    h.deps.getJobState = async (tabId) => {
      h.deps.getJobState = originalGet;
      entered.open();
      await read.promise;
      return originalGet(tabId);
    };
    // 読み込み直後を模し、注入前は PING に応答しない（新処理の注入完了まで止めておく）
    const originalSend = h.deps.sendToTab.getMockImplementation()!;
    h.deps.sendToTab.mockImplementation(async (tabId, request) => {
      if (request.type === "PING") {
        h.sent.push({ tabId, request });
        throw new Error("Receiving end does not exist");
      }
      return originalSend(tabId, request);
    });
    h.deps.injectContentScript.mockImplementationOnce(() => injectGate.promise);

    const verifying = h.coordinator.handleTabUpdated(TAB, { status: "complete" });
    await entered.promise;
    const next = h.coordinator.startJob(TAB);
    read.open();
    await verifying;
    injectGate.open();

    expect(await next).toEqual({ status: "done", streamId: `${TAB}-s2` });
    expect(h.states.get(TAB)).toEqual({ status: "done", streamId: `${TAB}-s2` });
    expect(h.sent.slice(sentBefore).map((message) => message.request.type)).not.toContain("PING");
  });

  it("再起動後の changeInfo.url 読み取り中にタブが閉じられたら、RESTORE を送らない（#111）", async () => {
    const read = gate();
    const entered = gate();
    const h = makeHarness();
    await h.coordinator.startJob(TAB);
    const sentBefore = h.sent.length;

    const restarted = h.restart();
    const original = h.deps.loadPageUrl;
    h.deps.loadPageUrl = async (tabId) => {
      h.deps.loadPageUrl = original;
      entered.open();
      await read.promise;
      return original(tabId);
    };

    const updating = restarted.handleTabUpdated(TAB, { url: "https://example.com/page2" });
    await entered.promise;
    const removing = restarted.handleTabRemoved(TAB);
    read.open();
    await Promise.all([updating, removing]);

    expect(h.states.has(TAB)).toBe(false);
    expect(h.sent.slice(sentBefore).map((message) => message.request.type)).not.toContain("RESTORE");
  });

  it("再起動後の changeInfo.url 読み取り中に別ページへの遷移が先着しても、復帰後に URL の記憶を古い URL で巻き戻さない（#111）", async () => {
    const read = gate();
    const entered = gate();
    const storageGate = gate();
    const h = makeHarness();
    await h.coordinator.startJob(TAB);

    const restarted = h.restart();
    const page2Url = "https://example.com/page2";
    const page3Url = "https://example.com/page3";
    const originalLoad = h.deps.loadPageUrl;
    h.deps.loadPageUrl = async (tabId) => {
      h.deps.loadPageUrl = originalLoad;
      entered.open();
      await read.promise;
      return originalLoad(tabId);
    };

    const updating1 = restarted.handleTabUpdated(TAB, { url: page2Url });
    await entered.promise;
    const jobOnPage2 = restarted.startJob(TAB);
    const updating2 = restarted.handleTabUpdated(TAB, { url: page3Url });
    read.open();
    await Promise.all([updating1, updating2, jobOnPage2]);

    // page3 で新処理を開始し、rememberUrl 前に #hash 移動が起きても tabUrls が page3Url のままなので中断されない
    h.config.tabUrl = page3Url;
    h.config.extractUrl = page3Url;
    h.deps.ensureStorageAccess = () => storageGate.promise;
    const sentBefore = h.sent.length;
    const jobOnPage3 = restarted.startJob(TAB);
    await tick();
    await restarted.handleTabUpdated(TAB, { url: `${page3Url}#sec` });
    storageGate.open();

    expect(await jobOnPage3).toEqual({ status: "done", streamId: `${TAB}-s3` });
    expect(h.pageUrls.get(TAB)).toBe(page3Url);
    expect(h.sent.slice(sentBefore).map((message) => message.request.type)).not.toContain("RESTORE");
  });
});

it("待機タブの連続遷移では解除せず、再起動後の完了タブは保存した識別子で解除する", async () => {
  const h = makeHarness();
  for (const url of [PAGE_URL, PAGE_URL + "2", PAGE_URL + "3"]) {
    await h.coordinator.handleTabUpdated(TAB, { url });
  }
  expect(h.sent).toEqual([]);
  h.states.set(TAB, { status: "done", streamId: "saved" });
  h.pageUrls.set(TAB, PAGE_URL);
  await h.restart().handleTabUpdated(TAB, { url: PAGE_URL + "2" });
  expect(h.sent[0]?.request).toMatchObject({ type: "RESTORE", streamId: "saved" });
});

it("PING が失敗応答なら完了状態を消す", async () => {
  const h = makeHarness({ sendToTab: async () => ({ ok: false, message: "closed" }) });
  h.states.set(TAB, { status: "done" });
  await h.coordinator.handleTabUpdated(TAB, { status: "complete" });
  expect(h.states.has(TAB)).toBe(false);
});

it("通知の処理中にタブを閉じると、遅い通知・中止・解除は無視する", async () => {
  const wait = gate();
  const h = makeHarness({
    getJobState: async () => {
      await wait.promise;
      return { status: "done", streamId: "saved" };
    },
  });
  const close = h.coordinator.handleOverlayClosed(TAB, "saved");
  await tick();
  const removed = h.coordinator.handleTabRemoved(TAB);
  wait.open();
  await Promise.all([close, removed]);
  expect(await h.coordinator.cancelJob(TAB)).toEqual({ status: "idle" });
  expect(await h.coordinator.restoreJob(TAB)).toEqual({ status: "idle" });
  await h.coordinator.handleOverlayClosed(TAB, "saved");
  expect(h.sent).toEqual([]);
  expect(h.stages()).toEqual(["idle"]);
});
