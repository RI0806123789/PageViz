import { afterEach, describe, expect, it, vi } from "vitest";
import { GeminiError, generateArtifact, parseGeminiResponse, stripCodeFence } from "./gemini";

const page = { title: "題", url: "https://example.com/", text: "本文", truncated: false };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function candidate(text: string, finishReason = "STOP") {
  return { candidates: [{ content: { parts: [{ text }] }, finishReason }] };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("stripCodeFence", () => {
  it("```html で囲まれていれば中身だけを返す", () => {
    expect(stripCodeFence("```html\n<p>a</p>\n```")).toBe("<p>a</p>");
  });

  it("囲まれていなければそのまま返す", () => {
    expect(stripCodeFence("  <p>a</p>  ")).toBe("<p>a</p>");
  });
});

describe("parseGeminiResponse", () => {
  it("HTML を取り出す", () => {
    expect(parseGeminiResponse(candidate("<!doctype html><p>a</p>"))).toBe("<!doctype html><p>a</p>");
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

  it("HTML でない応答は API_ERROR", () => {
    expect(() => parseGeminiResponse(candidate("申し訳ありませんが"))).toThrow(/HTML/);
  });
});

describe("generateArtifact", () => {
  const options = { apiKey: "test-key", model: "m", page };

  it("API キーは URL ではなくヘッダーで送る", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(candidate("<p>ok</p>")));
    vi.stubGlobal("fetch", fetchMock);

    const html = await generateArtifact(options);

    expect(html).toBe("<p>ok</p>");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).not.toContain("test-key");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("test-key");
  });

  it.each([400, 403])("HTTP %i は API キー確認を促すエラーにする", async (status) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ error: { message: "x" } }, status)));

    await expect(generateArtifact(options)).rejects.toThrow(/API キー/);
  });

  it("HTTP 429 は利用上限のエラーにする", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({}, 429)));

    await expect(generateArtifact(options)).rejects.toThrow(/利用上限/);
  });

  it("接続失敗は API_ERROR", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    await expect(generateArtifact(options)).rejects.toMatchObject({ code: "API_ERROR" });
  });

  it("タイムアウトすると TIMEOUT", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
      }),
    );

    const result = generateArtifact({ ...options, timeoutMs: 1000 });
    const assertion = expect(result).rejects.toMatchObject({ code: "TIMEOUT" });
    await vi.advanceTimersByTimeAsync(1000);

    await assertion;
  });
});
