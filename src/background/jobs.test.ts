import { afterEach, describe, expect, it, vi } from "vitest";
import { seedDevApiKey } from "./dev-key";
import {
  cancelJob,
  handleOverlayClosed,
  handleTabRemoved,
  handleTabUpdated,
  isSupportedUrl,
  restoreJob,
  startJob,
  toErrorState,
} from "./jobs";
import { GeminiError } from "./gemini";

describe("isSupportedUrl", () => {
  it.each(["https://example.com/a", "http://localhost:3000/"])("%s は対象", (url) => {
    expect(isSupportedUrl(url)).toBe(true);
  });

  it.each([
    "chrome://version",
    "chrome-extension://abc/popup.html",
    "about:blank",
    "file:///C:/a.html",
    "https://chromewebstore.google.com/detail/x",
    "https://chromewebstore.google.com",
    "http://chromewebstore.google.com/detail/x",
    "https://chrome.google.com/webstore/detail/x",
    "http://chrome.google.com/webstore",
    "",
    undefined,
  ])("%s は対象外", (url) => {
    expect(isSupportedUrl(url)).toBe(false);
  });
});

describe("toErrorState（API キーの伏せ字）", () => {
  // 偽のキー（8 文字以上。短い値は、ふつうの語を壊すので、伏せない）
  const key = "dummy-api-key-12345";

  it("予期しない例外のメッセージに、API キーが混ざっていても、状態（storage.session に保存・ポップアップに表示）には残さない", () => {
    const state = toErrorState(new Error(`fetch failed: https://example.com/?key=${key}`), [key]);

    expect(state).toMatchObject({ status: "error", code: "UNKNOWN" });
    expect(JSON.stringify(state)).not.toContain(key);
  });

  it("API 由来のエラー（GeminiError）のメッセージも、二重に通す", () => {
    const state = toErrorState(new GeminiError("API_ERROR", `HTTP 400: bad ${key}`), [key]);

    expect(state).toMatchObject({ status: "error", code: "API_ERROR" });
    expect(JSON.stringify(state)).not.toContain(key);
  });

  it("キーがなければ（前提確認の前に失敗したとき）、メッセージはそのまま", () => {
    expect(toErrorState(new Error("boom"))).toMatchObject({ status: "error", code: "UNKNOWN" });
    expect(JSON.stringify(toErrorState(new Error("boom")))).toContain("boom");
  });

  it("Error でない値が投げられても、落ちない", () => {
    expect(toErrorState(`文字列 ${key}`, [key])).toMatchObject({ status: "error", code: "UNKNOWN" });
    expect(JSON.stringify(toErrorState(`文字列 ${key}`, [key]))).not.toContain(key);
  });
});

describe("seedDevApiKey", () => {
  it("__DEV_API_KEY__ が未定義の環境（Vitest など）で呼んでも ReferenceError にならない", async () => {
    await expect(seedDevApiKey()).resolves.toBeUndefined();
  });
});

describe("ジョブ制御の非同期競合", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setupChromeMock(overrides?: {
    onSendMessage?: (tabId: number, msg: unknown) => Promise<unknown>;
    onSessionRemove?: (key: string) => Promise<void>;
  }) {
    const localData: Record<string, unknown> = {
      consent: { version: 1, acceptedAt: 1 },
      apiKey: "valid-key",
      settings: { model: "gemini-flash-latest" },
    };
    const sessionData: Record<string, unknown> = {};
    const sentMessages: { tabId: number; msg: unknown }[] = [];

    const chromeMock = {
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
            if (overrides?.onSessionRemove) await overrides.onSessionRemove(key);
            delete sessionData[key];
          }),
        },
      },
      tabs: {
        get: vi.fn(async (tabId: number) => ({ id: tabId, url: "https://example.com/page" })),
        sendMessage: vi.fn(async (tabId: number, msg: unknown) => {
          sentMessages.push({ tabId, msg });
          if (overrides?.onSendMessage) return overrides.onSendMessage(tabId, msg);
          const type = (msg as { type?: string }).type;
          if (type === "EXTRACT") {
            return {
              ok: true,
              page: { title: "題", url: "https://example.com/page", text: "あ".repeat(150), truncated: false },
            };
          }
          return { ok: true };
        }),
      },
      scripting: {
        executeScript: vi.fn(async () => []),
      },
    };
    vi.stubGlobal("chrome", chromeMock);
    return { localData, sessionData, sentMessages, chromeMock };
  }

  it("cancelJob の storage 削除完了前に再 startJob しても STALE_JOB_MS で空振りせず完了する", async () => {
    let releaseRemove!: () => void;
    const removeGate = new Promise<void>((r) => (releaseRemove = r));
    let blockRemoveOnce = true;

    const { sessionData } = setupChromeMock({
      onSessionRemove: async () => {
        if (blockRemoveOnce) {
          blockRemoveOnce = false;
          await removeGate;
        }
      },
    });

    let callCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        callCount += 1;
        if (callCount === 1) {
          return new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          });
        }
        return Promise.resolve(
          new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "<p>ok</p>" }] }, finishReason: "STOP" }] })),
        );
      }),
    );

    const job1 = startJob(10);
    await vi.waitFor(() => expect((sessionData["job:10"] as { stage?: string } | undefined)?.stage).toBe("generate"));

    // cancelJob を開始するが、storage.session.remove はまだ完了していない状態で即座に 2 回目を開始する
    const cancelPromise = cancelJob(10);
    const job2 = startJob(10);
    releaseRemove();

    expect(await cancelPromise).toEqual({ status: "idle" });
    expect(await job1).toEqual({ status: "idle" });
    expect(await job2).toEqual({ status: "done" });
    expect(sessionData["job:10"]).toEqual({ status: "done" });
  });

  it("抽出結果の URL が対象のページでなければ、Gemini へ送らず UNSUPPORTED_PAGE にする（コンテンツスクリプトの応答も再検証する）", async () => {
    const { sessionData } = setupChromeMock({
      onSendMessage: async (_tabId, msg) => {
        if ((msg as { type?: string }).type === "EXTRACT") {
          return { ok: true, page: { title: "題", url: "javascript:alert(1)", text: "あ".repeat(150), truncated: false } };
        }
        return { ok: true };
      },
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const state = await startJob(60);

    expect(state).toMatchObject({ status: "error", code: "UNSUPPORTED_PAGE" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sessionData["job:60"]).toMatchObject({ status: "error", code: "UNSUPPORTED_PAGE" });
  });

  it("Gemini へ送る本文に、URL の認証情報とフラグメントを含めない（コンテンツスクリプトが整えていなくても）", async () => {
    setupChromeMock({
      onSendMessage: async (_tabId, msg) => {
        if ((msg as { type?: string }).type === "EXTRACT") {
          return {
            ok: true,
            page: { title: "題", url: "https://user:pw-SECRET@example.com/a#access_token=TOKEN-SECRET", text: "あ".repeat(150), truncated: false },
          };
        }
        return { ok: true };
      },
    });
    // 送信の内容だけを見る（応答は返さない。中止されたら、実際の fetch と同じく、拒否する）
    const fetchMock = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const job = startJob(61);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const sent = typeof init.body === "string" ? init.body : "";
    expect(sent).not.toBe("");
    expect(sent).toContain("https://example.com/a");
    expect(sent).not.toContain("pw-SECRET");
    expect(sent).not.toContain("TOKEN-SECRET");

    await cancelJob(61);
    await job;
  });

  it("処理の識別子（streamId）は、暗号論的な乱数（UUID）で、処理のたびに異なる", async () => {
    const { sentMessages } = setupChromeMock();
    const section = "<!doctype html><html><head></head><body><main><section><p>一</p></section></main></body></html>";
    const sse = () =>
      new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: section }] }, finishReason: "STOP" }] })}\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(sse())));

    await startJob(50);
    await startJob(50);

    const ids = sentMessages
      .map((m) => m.msg as { type?: string; streamId?: string })
      .filter((m) => m.type === "RENDER_START")
      .map((m) => m.streamId);
    expect(ids).toHaveLength(2);
    for (const id of ids) expect(id).toMatch(/^50-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("タブクローズ後に遅れてジョブが終了しても storage.session に孤立データを残さない", async () => {
    const { sessionData } = setupChromeMock();
    let finishFetch!: () => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            finishFetch = () =>
              resolve(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "<p>ok</p>" }] }, finishReason: "STOP" }] })));
          }),
      ),
    );

    const job1 = startJob(20);
    await vi.waitFor(() => expect(sessionData["job:20"]).toBeDefined());

    await handleTabRemoved(20);
    expect(sessionData["job:20"]).toBeUndefined();

    finishFetch();
    expect(await job1).toEqual({ status: "idle" });
    expect(sessionData["job:20"]).toBeUndefined();
  });

  it("SPA 遷移（changeInfo.url 変化）ではリセット＆RESTORE し、同一ページ内ハッシュ遷移では維持する", async () => {
    const { sessionData, sentMessages } = setupChromeMock();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "<p>ok</p>" }] }, finishReason: "STOP" }] })),
      ),
    );

    expect(await startJob(30)).toEqual({ status: "done" });
    expect(sessionData["job:30"]).toEqual({ status: "done" });

    // 同一ページのハッシュ変化では状態を捨てない
    await handleTabUpdated(30, { url: "https://example.com/page#section-2" });
    expect(sessionData["job:30"]).toEqual({ status: "done" });

    // 別パスへの SPA 遷移では RESTORE を送り、状態を idle に戻す
    sentMessages.length = 0;
    await handleTabUpdated(30, { url: "https://example.com/other-article" });
    expect(sessionData["job:30"]).toBeUndefined();
    expect(sentMessages.some((m) => (m.msg as { type?: string }).type === "RESTORE")).toBe(true);
  });

  it("古いオーバーレイの OVERLAY_CLOSED や restoreJob 中の再実行が、新しいジョブの状態を上書きしない", async () => {
    let releaseRestore!: () => void;
    const restoreGate = new Promise<void>((r) => (releaseRestore = r));
    const { sessionData } = setupChromeMock({
      onSendMessage: async (_tabId, msg) => {
        const type = (msg as { type?: string }).type;
        if (type === "RESTORE") {
          await restoreGate;
          return { ok: true };
        }
        if (type === "EXTRACT") {
          return {
            ok: true,
            page: { title: "題", url: "https://example.com/page", text: "あ".repeat(150), truncated: false },
          };
        }
        return { ok: true };
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          }),
      ),
    );

    // restoreJob がタブ応答を待っている間に新しい startJob が始まる
    const restoring = restoreJob(40);
    const nextJob = startJob(40);
    await vi.waitFor(() => expect((sessionData["job:40"] as { status?: string } | undefined)?.status).toBe("loading"));

    // 古い streamId の OVERLAY_CLOSED が遅れて届いても、進行中の新ジョブは壊れない
    await handleOverlayClosed(40, "old-stream-id");
    expect((sessionData["job:40"] as { status?: string } | undefined)?.status).toBe("loading");

    releaseRestore();
    await restoring;
    expect((sessionData["job:40"] as { status?: string } | undefined)?.status).toBe("loading");

    await cancelJob(40);
    await nextJob;
  });

  it("同一 SSE バッチで第 1 セクションの直後に API エラーが返ったとき、RENDER_START が遅れて発火して孤立表示を残さない", async () => {
    const { sentMessages, sessionData } = setupChromeMock();
    const firstSec = "<!doctype html><html><head></head><body><main><section><p>一</p></section>";
    const sseBody =
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: firstSec }] } }] })}\n\n` +
      `data: ${JSON.stringify({ error: { code: 500, message: "internal failure" } })}\n\n`;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(sseBody, { headers: { "content-type": "text/event-stream" } })),
    );

    const state = await startJob(70);

    expect(state).toMatchObject({ status: "error", code: "API_ERROR" });
    expect(sessionData["job:70"]).toMatchObject({ status: "error", code: "API_ERROR" });
    // RENDER_START 後に取りこぼされることがない（未送信で抑止されるか、送信されていれば必ず後ろに RESTORE が続く）
    const types = sentMessages.map((m) => (m.msg as { type?: string }).type);
    const lastRender = types.lastIndexOf("RENDER_START");
    const lastRestore = types.lastIndexOf("RESTORE");
    expect(lastRender === -1 || lastRestore > lastRender).toBe(true);
  });

  const okFetch = () =>
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "<p>ok</p>" }] }, finishReason: "STOP" }] })),
    );
  const typesOf = (sent: { msg: unknown }[]): (string | undefined)[] => sent.map((m) => (m.msg as { type?: string }).type);

  it("同じ URL への pushState / replaceState（読み込みの開始ではない）では、図解の表示と done を維持する", async () => {
    const { sessionData, sentMessages } = setupChromeMock();
    vi.stubGlobal("fetch", okFetch());
    expect(await startJob(60)).toEqual({ status: "done" });
    sentMessages.length = 0;

    await handleTabUpdated(60, { url: "https://example.com/page" });
    await handleTabUpdated(60, { url: "https://example.com/page#a" });
    await handleTabUpdated(60, { url: "https://example.com/page#a" }); // 同じ URL への replaceState（ハッシュつき）
    await handleTabUpdated(60, { url: "https://example.com/page" }); // ハッシュを外す

    expect(sessionData["job:60"]).toEqual({ status: "done" });
    expect(typesOf(sentMessages)).not.toContain("RESTORE");
  });

  it("サービスワーカーの再起動後（メモリの URL が失われた後）も、同一ページ内の #hash 移動では、図解の表示と done を維持する", async () => {
    const { sessionData, sentMessages } = setupChromeMock();
    vi.stubGlobal("fetch", okFetch());
    expect(await startJob(61)).toEqual({ status: "done" });
    expect(sessionData["jobUrl:61"]).toBe("https://example.com/page");

    // サービスワーカーの再起動を、モジュールの読み直し（メモリの状態の消失）で真似る。storage.session は残る。
    vi.resetModules();
    const restarted = await import("./jobs");
    sentMessages.length = 0;

    await restarted.handleTabUpdated(61, { url: "https://example.com/page#sec2" });
    await restarted.handleTabUpdated(61, { url: "https://example.com/page" });
    expect(sessionData["job:61"]).toEqual({ status: "done" });
    expect(typesOf(sentMessages)).not.toContain("RESTORE");

    // 別のパスへの遷移では、再起動後でも、取り除いて待機に戻す
    vi.resetModules();
    const restartedAgain = await import("./jobs");
    await restartedAgain.handleTabUpdated(61, { url: "https://example.com/other#x" });
    expect(sessionData["job:61"]).toBeUndefined();
    expect(typesOf(sentMessages)).toContain("RESTORE");
  });

  it("タブを閉じたら、表示したページの URL の記録も消す", async () => {
    const { sessionData } = setupChromeMock();
    vi.stubGlobal("fetch", okFetch());
    await startJob(62);
    expect(sessionData["jobUrl:62"]).toBeDefined();
    await handleTabRemoved(62);
    expect(sessionData["jobUrl:62"]).toBeUndefined();
  });

  it("止まったサービスワーカーが残した「処理中」（孤立）は、待たずに新しく始め、書きかけの表示を取り除く", async () => {
    const { sessionData, sentMessages } = setupChromeMock();
    vi.stubGlobal("fetch", okFetch());
    const now = Date.now();
    sessionData["job:63"] = { status: "loading", stage: "generate", startedAt: now - 1_000, stageStartedAt: now - 1_000 };

    expect(await startJob(63)).toEqual({ status: "done" }); // 以前は、4 分間は「処理中」のまま返っていた
    const types = typesOf(sentMessages);
    expect(types).toContain("RESTORE");
    expect(types.indexOf("RESTORE")).toBeLessThan(types.indexOf("EXTRACT"));
  });

  it("孤立した「処理中」を「中止」すると、書きかけの表示も取り除く。実行中の処理があるときは、余計な RESTORE を送らない", async () => {
    const { sessionData, sentMessages } = setupChromeMock();
    const now = Date.now();
    sessionData["job:64"] = { status: "loading", stage: "render", startedAt: now, stageStartedAt: now };

    expect(await cancelJob(64)).toEqual({ status: "idle" });
    expect(sessionData["job:64"]).toBeUndefined();
    expect(sentMessages.filter((m) => (m.msg as { type?: string }).type === "RESTORE")).toHaveLength(1);

    // 準備の段階（表示はまだない）の孤立状態では、取り除く対象がない
    sentMessages.length = 0;
    sessionData["job:65"] = { status: "loading", stage: "extract", startedAt: now, stageStartedAt: now };
    await cancelJob(65);
    expect(sessionData["job:65"]).toBeUndefined();
    expect(typesOf(sentMessages)).not.toContain("RESTORE");
  });
});
