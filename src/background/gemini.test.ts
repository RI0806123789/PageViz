import { afterEach, describe, expect, it, vi } from "vitest";
import { JobCancelledError } from "./cancel";
import { GeminiError, generateArtifact, parseGeminiResponse } from "./gemini";

const page = { title: "題", url: "https://example.com/", text: "本文", truncated: false };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function candidate(text: string, finishReason = "STOP") {
  return { candidates: [{ content: { parts: [{ text }] }, finishReason }] };
}

// 拒否される Promise から、エラーを取り出す（成功してしまったら、テストを失敗させる）
async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("拒否されるはずが、成功した");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("parseGeminiResponse", () => {
  it("HTML を取り出す", () => {
    expect(parseGeminiResponse(candidate("<!doctype html><p>a</p>"))).toBe("<!doctype html><p>a</p>");
  });

  it("thought: true の思考パートを除いて HTML だけを取り出す", () => {
    const body = {
      candidates: [
        {
          content: {
            parts: [
              { text: "まず構成を考えます…", thought: true },
              { text: "```html\n<!doctype html><p>結果</p>\n```" },
            ],
          },
          finishReason: "STOP",
        },
      ],
    };
    expect(parseGeminiResponse(body)).toBe("<!doctype html><p>結果</p>");
  });

  it("入力がブロックされた場合は API_ERROR", () => {
    expect(() => parseGeminiResponse({ promptFeedback: { blockReason: "SAFETY" } })).toThrow(GeminiError);
  });

  it("本文が空なら API_ERROR", () => {
    expect(() => parseGeminiResponse({ candidates: [] })).toThrow(GeminiError);
  });

  it("MAX_TOKENS で打ち切られた場合は API_ERROR", () => {
    expect(() => parseGeminiResponse(candidate("<p>途中", "MAX_TOKENS"))).toThrow(/打ち切られ/);
  });

  it.each(["SAFETY", "RECITATION", "PROHIBITED_CONTENT", "SPII"])(
    "異常な finishReason（%s）で途中終了した場合は、不完全な HTML を返さず API_ERROR にする",
    (reason) => {
      expect(() => parseGeminiResponse(candidate("<p>途中</p>", reason))).toThrow(new RegExp(reason));
    },
  );

  it("HTML でない応答は API_ERROR", () => {
    expect(() => parseGeminiResponse(candidate("申し訳ありませんが"))).toThrow(/HTML/);
  });

  it.each([
    "A < B のとき、X は Y より小さくなります。",
    "a<b のとき x>y になります。",
    "1<2、<3、x <= y",
    "説明の中の </p> だけの閉じタグ",
  ])("「<」を含むだけの平文は HTML とみなさない（#326）: %s", (text) => {
    expect(() => parseGeminiResponse(candidate(text))).toThrow(/HTML ではありません/);
  });

  it.each([
    "<p>数式</p>",
    "<!doctype html><html><body></body></html>",
    "```html\n<main><section><p>本文</p></section></main>\n```",
    "図解は次のとおりです。\n<svg viewBox='0 0 1 1'><text>x</text></svg>",
    "<main><section>閉じタグが抜けた図解",
    "一行目<br>二行目",
  ])("HTML の断片・文書・コードフェンスつきは、従来どおり受け付ける（#326）: %s", (text) => {
    expect(() => parseGeminiResponse(candidate(text))).not.toThrow();
  });

  it("閉じていない「<」が大量にあっても、短い時間で判定する（#326）", () => {
    const started = performance.now();
    expect(() => parseGeminiResponse(candidate(`x${"<a".repeat(200_000)}`))).toThrow(/HTML/);
    expect(() => parseGeminiResponse(candidate(`x<${"a".repeat(400_000)}`))).toThrow(/HTML/);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe("generateArtifact", () => {
  const options = { apiKey: "test-key", model: "m", page };

  it("API キーの前後の空白を除き、URL ではなくヘッダーで送る", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(candidate("<p>ok</p>")));
    vi.stubGlobal("fetch", fetchMock);

    const result = await generateArtifact({ ...options, apiKey: " \ttest-key\n" });

    expect(result).toMatchObject({ streamed: false, html: "<p>ok</p>" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).not.toContain("test-key");
    expect(url).toContain(":streamGenerateContent?alt=sse");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("test-key");
  });

  it("送信するリクエスト本文のページ URL に、クエリ内の認証情報を含めない", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(candidate("<p>ok</p>")));
    vi.stubGlobal("fetch", fetchMock);
    const sourcePage = { ...page, url: "https://example.com/article?access_token=dummy-token&code=dummy-code" };

    await generateArtifact({ ...options, page: sourcePage });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.body).toContain("URL: https://example.com/article");
    expect(init.body).not.toContain("access_token");
    expect(init.body).not.toContain("dummy-token");
    expect(init.body).not.toContain("dummy-code");
    expect(sourcePage.url).toContain("?access_token=");
  });

  // 実際の Google の応答の形（ダミーのキーで確認したもの）
  const invalidKeyBody = {
    error: {
      code: 400,
      message: "API key not valid. Please pass a valid API key.",
      status: "INVALID_ARGUMENT",
      details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID" }],
    },
  };
  const deniedBody = {
    error: {
      code: 403,
      message: "Permission denied on the service.",
      status: "PERMISSION_DENIED",
      details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "ACCESS_DENIED" }],
    },
  };

  it("ヘッダーにできない形のキー（全角文字・空白）は、通信せず、ネットワークの問題ではなく、キーの形式の問題として伝える", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    for (const apiKey of ["ダミー値-secret", "secret ab cd", "secret\nabcd"]) {
      const error = await rejection(generateArtifact({ ...options, apiKey }));
      expect(error).toBeInstanceOf(GeminiError);
      expect(error.message).toMatch(/API キーが無効.*空白|全角/);
      expect(error.message).not.toMatch(/接続できません/);
      expect(error.message).not.toContain(apiKey);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("HTTP 400 + API_KEY_INVALID は、キーが無効と伝え、理由も添える", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(invalidKeyBody, 400)));

    await expect(generateArtifact(options)).rejects.toThrow(/API キーが無効.*HTTP 400 API_KEY_INVALID/);
  });

  it("HTTP 403 は、キーが無効とは決めつけず、権限・制限の確認を促し、理由も添える", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(deniedBody, 403)));

    const error = await rejection(generateArtifact(options));
    expect(error.message).toMatch(/この API キーでは利用できません/);
    expect(error.message).toMatch(/HTTP 403 ACCESS_DENIED/);
    expect(error.message).not.toMatch(/キーが無効/);
  });

  it("理由のない HTTP 400 は、キーのせいにしない（原因を隠さない）", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ error: { message: "bad request body" } }, 400)));

    const error = await rejection(generateArtifact(options));
    expect(error.message).toMatch(/リクエストが受け付けられませんでした/);
    expect(error.message).toContain("bad request body");
    expect(error.message).not.toMatch(/キーが無効/);
  });

  it("HTTP 404 は、モデル一覧から選び直すよう促す", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ error: { message: "models/x is not found" } }, 404)));

    await expect(generateArtifact(options)).rejects.toThrow(/モデルが見つかりません.*一覧から選び直/);
  });

  it("HTTP 429 は利用上限のエラーにする", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({}, 429)));

    await expect(generateArtifact(options)).rejects.toThrow(/利用上限/);
  });

  it("接続失敗は API_ERROR", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    await expect(generateArtifact(options)).rejects.toMatchObject({ code: "API_ERROR" });
  });

  it("最初の応答がないままタイムアウトすると TIMEOUT（応答が始まらなかったと伝える）", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
      }),
    );

    const result = generateArtifact({ ...options, timeouts: { firstResponseMs: 1000 } });
    const assertion = expect(result).rejects.toMatchObject({ code: "TIMEOUT", message: expect.stringMatching(/1 秒以内に始まりませんでした/) });
    await vi.advanceTimersByTimeAsync(1000);

    await assertion;
  });

  it("HTTP 200 の後、非 SSE ボディ読込中にタイムアウトした場合は API_ERROR ではなく TIMEOUT になる", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            init.signal?.addEventListener("abort", () => {
              controller.error(new DOMException("aborted", "AbortError"));
            });
          },
        });
        return Promise.resolve(new Response(stream, { status: 200, headers: { "content-type": "application/json" } }));
      }),
    );

    const result = generateArtifact({ ...options, timeouts: { idleMs: 1000 } });
    const assertion = expect(result).rejects.toMatchObject({ code: "TIMEOUT" });
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });

  it("HTTP エラーの本体を読む途中でタイムアウトした場合は、API_ERROR ではなく TIMEOUT になる（#94）", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            init.signal?.addEventListener("abort", () => {
              controller.error(new DOMException("aborted", "AbortError"));
            });
          },
        });
        return Promise.resolve(new Response(stream, { status: 503 }));
      }),
    );

    const result = generateArtifact({ ...options, timeouts: { firstResponseMs: 1000 } });
    const assertion = expect(result).rejects.toMatchObject({ code: "TIMEOUT" });
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });

  it("HTTP エラーの本体が上限より大きい場合は、読み切らずにステータスだけで伝える（#94）", async () => {
    const huge = JSON.stringify({ error: { code: 500, message: "x".repeat(200), status: "INTERNAL" } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(huge, { status: 500 })));

    const error = await generateArtifact({ ...options, sizeLimits: { responseChars: 100 } }).catch((e: unknown) => e);

    expect(error).toMatchObject({ code: "API_ERROR" });
    expect((error as Error).message).not.toContain("x".repeat(50));
  });

  it("HTTP 200 で不正な JSON や非配列の parts が返った場合は、通信失敗ではなく API_ERROR にする", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>gateway</html>", { status: 200 })));
    await expect(generateArtifact(options)).rejects.toMatchObject({
      code: "API_ERROR",
      message: expect.stringMatching(/不正な形式/),
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ candidates: [{ content: { parts: "not-array" } }] }, 200)),
    );
    await expect(generateArtifact(options)).rejects.toMatchObject({
      code: "API_ERROR",
      message: expect.stringMatching(/結果を受け取れませんでした/),
    });
  });

  describe("中止（signal）", () => {
    // 通信中に abort されると、fetch が AbortError で拒否される実際の動きを真似る
    const hangingFetch = () =>
      vi.fn((_url: string, init: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
      });

    it("すでに中止されていれば、通信を始めずに JobCancelledError", async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const controller = new AbortController();
      controller.abort();

      const error = await rejection(generateArtifact({ ...options, signal: controller.signal }));

      expect(error).toBeInstanceOf(JobCancelledError);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("通信中に中止されると、通信を打ち切り、JobCancelledError（API_ERROR や TIMEOUT ではない）", async () => {
      const fetchMock = hangingFetch();
      vi.stubGlobal("fetch", fetchMock);
      const controller = new AbortController();

      const result = rejection(generateArtifact({ ...options, signal: controller.signal }));
      controller.abort();
      const error = await result;

      expect(error).toBeInstanceOf(JobCancelledError);
      expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].signal?.aborted).toBe(true);
    });

    it("中止がタイムアウトより先なら、中止として扱う", async () => {
      vi.useFakeTimers();
      vi.stubGlobal("fetch", hangingFetch());
      const controller = new AbortController();

      const result = rejection(generateArtifact({ ...options, timeouts: { firstResponseMs: 5000 }, signal: controller.signal }));
      await vi.advanceTimersByTimeAsync(1000);
      controller.abort();

      expect(await result).toBeInstanceOf(JobCancelledError);
    });

    it("中止されなければ、通常どおり結果を返す（信号を渡しても邪魔をしない）", async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(candidate("<p>ok</p>"))));

      const result = await generateArtifact({ ...options, signal: new AbortController().signal });

      expect(result).toEqual({ streamed: false, html: "<p>ok</p>" });
    });

    it("完了後に abort されても、何も起きない（後始末で、リスナーが外れている）", async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(candidate("<p>ok</p>"))));
      const controller = new AbortController();
      const removeSpy = vi.spyOn(controller.signal, "removeEventListener");

      await generateArtifact({ ...options, signal: controller.signal });
      controller.abort();

      expect(removeSpy).toHaveBeenCalledWith("abort", expect.any(Function));
    });
  });
});
