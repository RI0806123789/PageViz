import { afterEach, describe, expect, it, vi } from "vitest";
import { API_MAX_RESPONSE_CHARS } from "./constants";
import { ModelListError, listModels, normalizeModels, pickDefaultModel, sortModels } from "./models";
import { oversizedResponse } from "./oversizedResponseForTest";

const gen = ["generateContent", "countTokens"];
const raw = (name: string, methods = gen, displayName?: string) => ({ name: `models/${name}`, supportedGenerationMethods: methods, displayName });

afterEach(() => vi.unstubAllGlobals());

describe("normalizeModels", () => {
  it('"models/" の接頭辞を外し、generateContent に対応するモデルだけを残す', () => {
    const list = normalizeModels([raw("gemini-3.1-flash-lite"), raw("gemini-embedding-001", ["embedContent"])]);
    expect(list.map((m) => m.id)).toEqual(["gemini-3.1-flash-lite"]);
  });

  it("図解（テキスト出力）に向かないモデルを除く", () => {
    const names = [
      "gemini-3.1-flash-lite",
      "gemini-2.5-flash-preview-tts",
      "gemini-2.5-flash-image",
      "gemini-live-2.5-flash",
      "gemini-2.5-flash-native-audio",
      "gemini-robotics-er-1.5-preview",
      "gemini-2.5-computer-use-preview",
      "imagen-4.0-generate",
      "veo-3.0-generate",
      "gemma-3-27b-it", // gemini ではない
    ];
    expect(normalizeModels(names.map((n) => raw(n))).map((m) => m.id)).toEqual(["gemini-3.1-flash-lite"]);
  });

  it("除く語（live 等）を、単語の一部に含むだけのモデル（delivery 等）は残す（#270）", () => {
    const kept = ["gemini-3.5-delivery", "gemini-3.5-imagery"];
    const removed = ["gemini-3.5-live", "gemini-3.5-flash-live-001", "gemini-3.5-flash-tts2", "gemini-embedding-2", "gemini-3.5-image.1"];
    const ids = normalizeModels([...kept, ...removed].map((n) => raw(n))).map((m) => m.id);
    expect(ids).toHaveLength(kept.length);
    for (const id of kept) expect(ids).toContain(id);
  });

  it("重複と、名前のないものを除く", () => {
    const list = normalizeModels([raw("gemini-3.5-flash"), raw("gemini-3.5-flash"), { supportedGenerationMethods: gen }]);
    expect(list).toHaveLength(1);
  });

  it("表示名があれば、ID を添えた表示にする", () => {
    expect(normalizeModels([raw("gemini-3.1-flash-lite", gen, "Gemini 3.1 Flash-Lite")])[0]?.label).toBe(
      "Gemini 3.1 Flash-Lite（gemini-3.1-flash-lite）",
    );
    expect(normalizeModels([raw("gemini-3.1-flash-lite")])[0]?.label).toBe("gemini-3.1-flash-lite");
  });

  it("表示名が ID と同じなら、重複させず ID だけにする", () => {
    expect(normalizeModels([raw("gemini-3.1-flash-lite", gen, "gemini-3.1-flash-lite")])[0]?.label).toBe("gemini-3.1-flash-lite");
  });
});

describe("sortModels", () => {
  const ids = (names: string[]) => sortModels(names.map((id) => ({ id, label: id }))).map((m) => m.id);

  it("別名（-latest）→ 安定版 → プレビュー・実験版の順で、各グループの中は新しい版が上", () => {
    expect(
      ids([
        "gemini-2.5-flash",
        "gemini-3.1-flash-lite-preview",
        "gemini-3.5-flash",
        "gemini-flash-latest",
        "gemini-3.1-flash-lite",
        "gemini-2.0-flash-exp",
      ]),
    ).toEqual([
      "gemini-flash-latest",
      "gemini-3.5-flash",
      "gemini-3.1-flash-lite",
      "gemini-2.5-flash",
      "gemini-3.1-flash-lite-preview",
      "gemini-2.0-flash-exp",
    ]);
  });

  it("版の数字を数として比べる（3.10 は 3.9 より新しい）", () => {
    expect(ids(["gemini-3.9-flash", "gemini-3.10-flash"])).toEqual(["gemini-3.10-flash", "gemini-3.9-flash"]);
  });

  it("複数桁の番号とグループが混在しても、グループ順のまま、各グループの中は数の大きい順で、入力は変えない（#307）", () => {
    const input = [
      "gemini-3.9-flash-preview",
      "gemini-3.9-flash",
      "gemini-pro-latest",
      "gemini-10.0-flash",
      "gemini-3.10-flash-preview",
      "gemini-3.10-flash",
      "gemini-flash-latest",
    ].map((id) => ({ id, label: id }));
    const before = input.map((m) => m.id);

    expect(sortModels(input).map((m) => m.id)).toEqual([
      "gemini-pro-latest",
      "gemini-flash-latest",
      "gemini-10.0-flash",
      "gemini-3.10-flash",
      "gemini-3.9-flash",
      "gemini-3.10-flash-preview",
      "gemini-3.9-flash-preview",
    ]);
    expect(input.map((m) => m.id)).toEqual(before);
  });

  it("単語の一部に exp を含む安定版モデル名（express 等）を実験版に誤降格しない", () => {
    expect(ids(["gemini-2.0-flash-exp", "gemini-3.5-express"])).toEqual([
      "gemini-3.5-express",
      "gemini-2.0-flash-exp",
    ]);
  });
});

describe("pickDefaultModel", () => {
  const models = normalizeModels([
    raw("gemini-flash-latest"),
    raw("gemini-3.5-flash"),
    raw("gemini-3.5-flash-lite"),
    raw("gemini-3.1-flash-lite-preview"),
  ]);

  it("希望のモデルが一覧にあれば、それを選ぶ", () => {
    expect(pickDefaultModel(models, "gemini-3.5-flash-lite")).toBe("gemini-3.5-flash-lite");
  });

  it("希望が一覧になければ、安定版の flash で最も新しいものを選ぶ", () => {
    expect(pickDefaultModel(models, "gemini-9-nothing")).toBe("gemini-3.5-flash");
    expect(pickDefaultModel(models)).toBe("gemini-3.5-flash");
  });

  it("flash がなければ flash-lite、それもなければ先頭", () => {
    expect(pickDefaultModel(normalizeModels([raw("gemini-3.5-flash-lite"), raw("gemini-3.5-pro")]))).toBe("gemini-3.5-flash-lite");
    expect(pickDefaultModel(normalizeModels([raw("gemini-3.5-pro")]))).toBe("gemini-3.5-pro");
  });

  it("一覧が空なら null", () => {
    expect(pickDefaultModel([])).toBeNull();
  });
});

describe("listModels", () => {
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  it("20 万件の応答でも、末尾の有効なモデルまで正規化する", async () => {
    const models = Array.from({ length: 200_000 }, (_, i) => i === 199_999 ? raw("gemini-3.5-flash") : {});
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok({ models })));
    const list = await listModels("k");
    expect(list.map((model) => model.id)).toEqual(["gemini-3.5-flash"]);
  });

  it("API キーはヘッダーで送り、URL に載せない", async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok({ models: [raw("gemini-3.1-flash-lite")] }));
    vi.stubGlobal("fetch", fetchMock);

    const list = await listModels("secret-key");

    expect(list.map((m) => m.id)).toEqual(["gemini-3.1-flash-lite"]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).not.toContain("secret-key");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("secret-key");
  });

  it("次のページがあれば、続けて取得する", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(ok({ models: [raw("gemini-3.5-flash")], nextPageToken: "TOKEN" }))
      .mockResolvedValueOnce(ok({ models: [raw("gemini-3.1-flash-lite")] }));
    vi.stubGlobal("fetch", fetchMock);

    const list = await listModels("k");

    expect(list.map((m) => m.id)).toEqual(["gemini-3.5-flash", "gemini-3.1-flash-lite"]);
    expect((fetchMock.mock.calls[1] as [string])[0]).toContain("pageToken=TOKEN");
  });

  it("無効なキー（400 + API_KEY_INVALID）は、理由つきのエラーにする", async () => {
    const body = { error: { code: 400, message: "API key not valid.", status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 400 })));

    const error = await listModels("bad").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ModelListError);
    expect((error as Error).message).toMatch(/API キーが無効.*API_KEY_INVALID/);
  });

  it("HTTP エラーの本体を読む途中で時間切れになったら、時間切れとして伝える（#94）", async () => {
    vi.useFakeTimers();
    try {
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

      const assertion = expect(listModels("k")).rejects.toThrow(/時間がかかりすぎた/);
      await vi.advanceTimersByTimeAsync(15_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("HTTP 200 の本体が上限を超えたら、Content-Length がなくても、読み切らずに打ち切る（#105）", async () => {
    const { response, state } = oversizedResponse(100_000, 100);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    const error = await listModels("k").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ModelListError);
    expect((error as Error).message).toMatch(/大きすぎる/);
    expect(state.cancelled).toBe(true);
    expect(state.pulls).toBe(API_MAX_RESPONSE_CHARS / 100_000 + 1);
  });

  it("接続できないときは、ネットワークの確認を促す", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    await expect(listModels("k")).rejects.toThrow(/接続できませんでした/);
  });

  it("エラーのメッセージに、渡した API キーが含まれない", async () => {
    const body = { error: { message: "bad key secret-key-123" } };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 400 })));

    const error = (await listModels("secret-key-123").catch((e: unknown) => e)) as Error;

    expect(error.message).not.toContain("secret-key-123");
  });

  it("空白や全角文字を含む無効なキーは、ネットワーク失敗ではなくキー無効エラーにする（前後空白はトリムする）", async () => {
    await expect(listModels("   ")).rejects.toThrow(/API キーが無効/);
    await expect(listModels("AIza日本語キー")).rejects.toThrow(/API キーが無効/);

    const fetchMock = vi.fn().mockResolvedValue(ok({ models: [raw("gemini-3.1-flash-lite")] }));
    vi.stubGlobal("fetch", fetchMock);
    await listModels("  good-key  ");
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].headers).toEqual({ "x-goog-api-key": "good-key" });
  });

  it("HTTP 200 で非 JSON や不正な構造が返った場合はエラーにし、重複する nextPageToken で無限ループしない", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>not json</html>", { status: 200 })));
    await expect(listModels("k")).rejects.toThrow(/不正な形式/);

    const loopFetch = vi
      .fn()
      .mockResolvedValueOnce(ok({ models: [raw("gemini-3.5-flash")], nextPageToken: "SAME" }))
      .mockResolvedValueOnce(ok({ models: [raw("gemini-3.1-flash-lite")], nextPageToken: "SAME" }))
      .mockResolvedValueOnce(ok({ models: [raw("gemini-2.5-flash")], nextPageToken: "SAME" }));
    vi.stubGlobal("fetch", loopFetch);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const list = await listModels("k");
    expect(loopFetch).toHaveBeenCalledTimes(2);
    expect(list.map((m) => m.id)).toEqual(["gemini-3.5-flash", "gemini-3.1-flash-lite"]);
    warnSpy.mockRestore();
  });
});
