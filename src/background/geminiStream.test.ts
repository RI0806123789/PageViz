// generateArtifact の逐次（onUnit）の動作。応答を SSE として少しずつ流し、単位の切り出し・失敗・中止を確かめる。
import { afterEach, describe, expect, it, vi } from "vitest";
import { oversizedResponse } from "../shared/oversizedResponseForTest";
import { JobCancelledError } from "./cancel";
import { type ArtifactResult, generateArtifact } from "./gemini";

// 逐次の結果（streamed: true）として取り出す。そうでなければ、テストを失敗させる。
function streamedOf(result: ArtifactResult): Extract<ArtifactResult, { streamed: true }> {
  if (!result.streamed) throw new Error("逐次の結果のはずが、一括の結果だった");
  return result;
}

const options = { apiKey: "test-key", model: "m", page: { title: "題", url: "https://example.com/", text: "本文", truncated: false } };

const DOC =
  "<!doctype html><html><head><style>p{margin:0}</style></head><body><main><h1>題</h1>" +
  "<section><p>一つ目</p></section><section><p>二つ目</p></section></main><script>1</script></body></html>";
const FIRST =
  "<!doctype html><html><head><style>p{margin:0}</style></head><body><main><h1>題</h1><section><p>一つ目</p></section>";
const SECOND = "<section><p>二つ目</p></section>";
const TAIL = "</main><script>1</script></body></html>";

const event = (text: string, finishReason?: string) => ({
  candidates: [{ content: { parts: [{ text }] }, ...(finishReason ? { finishReason } : {}) }],
});
const sseText = (events: unknown[], eol = "\n\n") => events.map((e) => `data: ${JSON.stringify(e)}${eol}`).join("");
const sseHeaders = { "content-type": "text/event-stream" };
const sseResponse = (events: unknown[], eol?: string) => new Response(sseText(events, eol), { headers: sseHeaders });

// バイト列を、指定の長さで区切って流す（通信の区切りが、イベントや文字の途中に来る場合を真似る）
function chunkedResponse(text: string, size: number): Response {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(offset, offset + size));
      offset += size;
    },
  });
  return new Response(stream, { headers: sseHeaders });
}

function collect() {
  const units: string[] = [];
  return { units, onUnit: (html: string) => void units.push(html) };
}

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
});

describe("generateArtifact（逐次）", () => {
  it.each(["BLOCK_REASON_UNSPECIFIED", "", {}])("ブロック理由が %j なら生成を続ける", async (blockReason) => {
    const events = [{ promptFeedback: { blockReason } }, event(FIRST, "STOP")];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse(events)));
    const { units, onUnit } = collect();

    await generateArtifact({ ...options, onUnit });

    expect(units).toEqual([FIRST]);
  });

  it("届いた HTML を、完結した <section> の単位で順に渡す（最初の単位は、先頭から）", async () => {
    const events = [event(DOC.slice(0, 60)), event(DOC.slice(60, 140)), event(DOC.slice(140), "STOP")];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse(events)));
    const { units, onUnit } = collect();

    const result = await generateArtifact({ ...options, onUnit });

    expect(units).toEqual([FIRST, SECOND]);
    expect(result).toEqual({ streamed: true, tail: TAIL, truncated: false });
  });

  it("単位は、その単位が完結した時点で渡す（応答が終わるのを待たない）", async () => {
    const encoder = new TextEncoder();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode(sseText([event(FIRST)])));
        await gate; // 残りは、あとから流す
        controller.enqueue(encoder.encode(sseText([event(SECOND + TAIL, "STOP")])));
        controller.close();
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream, { headers: sseHeaders })));
    const { units, onUnit } = collect();

    const pending = generateArtifact({ ...options, onUnit });
    await vi.waitFor(() => expect(units).toEqual([FIRST]));
    release();
    const result = await pending;

    expect(units).toEqual([FIRST, SECOND]);
    expect(streamedOf(result).tail).toBe(TAIL);
  });

  it("通信の区切りが、イベントや日本語の文字の途中に来ても、正しく読む（CRLF でも）", async () => {
    const body = sseText([event(DOC.slice(0, 90)), event(DOC.slice(90), "STOP")], "\r\n\r\n");
    for (const size of [1, 2, 3, 7, 50]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(chunkedResponse(body, size)));
      const { units, onUnit } = collect();

      const result = await generateArtifact({ ...options, onUnit });

      expect(units, `区切り ${size} バイト`).toEqual([FIRST, SECOND]);
      expect(streamedOf(result).tail, `区切り ${size} バイト`).toBe(TAIL);
    }
  });

  it("コードフェンスで囲まれていても、単位に分けられる", async () => {
    const events = [event("```html\n" + DOC.slice(0, 70)), event(DOC.slice(70) + "\n```", "STOP")];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse(events)));
    const { units, onUnit } = collect();

    const result = await generateArtifact({ ...options, onUnit });

    expect(units).toEqual([FIRST, SECOND]);
    expect(streamedOf(result).tail).toBe(TAIL);
  });

  it("onUnit を渡さなければ、逐次にせず、完成した HTML を返す", async () => {
    const events = [event(DOC.slice(0, 80)), event(DOC.slice(80), "STOP")];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse(events)));

    const result = await generateArtifact(options);

    expect(result).toEqual({ streamed: false, html: DOC });
  });

  it("<section> がなければ、onUnit を呼ばず、一括の表示のために全体を返す", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([event("<!doctype html><p>ok"), event("</p>", "STOP")])));
    const { units, onUnit } = collect();

    const result = await generateArtifact({ ...options, onUnit });

    expect(units).toEqual([]);
    expect(result).toMatchObject({ streamed: false, html: "<!doctype html><p>ok</p>" });
  });

  it("SSE でない応答（全体を 1 つの JSON にしたもの）も、単位に分けられる", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(event(DOC, "STOP")))));
    const { units, onUnit } = collect();

    const result = await generateArtifact({ ...options, onUnit });

    expect(units).toEqual([FIRST, SECOND]);
    expect(streamedOf(result).tail).toBe(TAIL);
  });

  it("MAX_TOKENS で打ち切られても、届いた単位までは活かし、書きかけの残りは捨てる", async () => {
    const cut = DOC.slice(0, DOC.indexOf("二つ目") + 1); // 2 つ目の途中
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([event(cut, "MAX_TOKENS")])));
    const { units, onUnit } = collect();

    const result = await generateArtifact({ ...options, onUnit });

    expect(units).toEqual([FIRST]);
    expect(result).toEqual({ streamed: true, tail: "", truncated: true });
  });

  it("MAX_TOKENS の後に終了理由が未指定のチャンクが届いても打ち切りを保つ", async () => {
    const events = [event(FIRST, "MAX_TOKENS"), { candidates: [{ finishReason: "FINISH_REASON_UNSPECIFIED" }] }];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse(events)));
    const { onUnit } = collect();

    await expect(generateArtifact({ ...options, onUnit })).resolves.toMatchObject({ streamed: true, truncated: true });
  });

  it("単位が 1 つもないまま MAX_TOKENS なら、従来どおりエラー", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([event("<!doctype html><section><p>途中", "MAX_TOKENS")])));
    const { onUnit } = collect();

    await expect(generateArtifact({ ...options, onUnit })).rejects.toThrow(/打ち切られ/);
  });

  it.each(["SAFETY", "RECITATION", "PROHIBITED_CONTENT", "SPII", "BLOCKLIST", "OTHER"])(
    "第 1 セクション送出後でも、異常な finishReason（%s）で停止したら正常完了にせず API_ERROR を投げる",
    async (reason) => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([event(FIRST), event(SECOND, reason)])));
      const { units, onUnit } = collect();

      const error = await rejection(generateArtifact({ ...options, onUnit }));

      expect(units).toEqual([FIRST]);
      expect(error).toMatchObject({ code: "API_ERROR", message: expect.stringContaining(reason) });
    },
  );

  it.each(["FINISH_REASON_UNSPECIFIED", "STOP"])("SAFETY の後に %s が続いても API_ERROR にする", async (finishReason) => {
    const events = [event(FIRST), event("", "SAFETY"), { candidates: [{ finishReason }] }];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse(events)));
    const { onUnit } = collect();

    await expect(generateArtifact({ ...options, onUnit })).rejects.toMatchObject({
      code: "API_ERROR", message: expect.stringContaining("SAFETY"),
    });
  });

  it("第 1 セクション送出後に finishReason なしでストリームが閉じた（クリーン EOF）場合も、正常完了にせず API_ERROR にする", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([event(FIRST), event("<section><p>書きかけ")])));
    const { units, onUnit } = collect();

    const error = await rejection(generateArtifact({ ...options, onUnit }));

    expect(units).toEqual([FIRST]);
    expect(error).toMatchObject({ code: "API_ERROR", message: expect.stringMatching(/途中で途切れ/) });
  });

  it("ストリーム末尾に壊れた JSON や未完結の断片が残って EOF になった場合は、握り潰さず API_ERROR にする", async () => {
    const brokenJsonBody = sseText([event(FIRST)]) + 'data: {"candidates":[{"content":{"parts":[{"text":"途中';
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(brokenJsonBody, { headers: sseHeaders })));
    const { onUnit } = collect();

    await expect(generateArtifact({ ...options, onUnit })).rejects.toMatchObject({
      code: "API_ERROR",
      message: expect.stringMatching(/途中で途切れ/),
    });

    const brokenLineBody = sseText([event(FIRST, "STOP")]) + "dat";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(brokenLineBody, { headers: sseHeaders })));
    await expect(generateArtifact({ ...options, onUnit: collect().onUnit })).rejects.toMatchObject({
      code: "API_ERROR",
      message: expect.stringMatching(/途中で途切れ/),
    });
  });

  it("思考対応モデルの thought: true パートが先頭にあっても画面に流出せず、後続の ```html フェンスも正しく剥がす", async () => {
    const thoughtEvent = {
      candidates: [{ content: { parts: [{ text: "<section><p>内部思考</p></section>", thought: true }] } }],
    };
    const events = [thoughtEvent, event("```html\n" + FIRST), event(SECOND + TAIL + "\n```", "STOP")];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse(events)));
    const { units, onUnit } = collect();

    const result = await generateArtifact({ ...options, onUnit });

    expect(units).toEqual([FIRST, SECOND]);
    expect(result).toEqual({ streamed: true, tail: TAIL, truncated: false });
  });

  it("末尾が単独 CR（\\r）で終わる SSE や先頭 BOM つきの SSE でも最終イベントを取りこぼさない", async () => {
    const raw = `\uFEFFdata: ${JSON.stringify(event(FIRST))}\r\rdata: ${JSON.stringify(event(SECOND + TAIL, "STOP"))}\r`;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(raw, { headers: sseHeaders })));
    const { units, onUnit } = collect();

    const result = await generateArtifact({ ...options, onUnit });

    expect(units).toEqual([FIRST, SECOND]);
    expect(result).toEqual({ streamed: true, tail: TAIL, truncated: false });
  });

  it("応答の途中で返されたエラー（HTTP 200 のまま）は、原因に合う文章にする", async () => {
    const failure = { error: { code: 429, message: "quota", status: "RESOURCE_EXHAUSTED" } };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([event(FIRST), failure])));
    const { onUnit } = collect();

    await expect(generateArtifact({ ...options, onUnit })).rejects.toThrow(/利用上限/);
  });

  it("入力のブロックを、応答の途中で知らされても、API_ERROR にする", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([{ promptFeedback: { blockReason: "SAFETY" } }])));
    const { onUnit } = collect();

    await expect(generateArtifact({ ...options, onUnit })).rejects.toMatchObject({ code: "API_ERROR" });
  });

  it("解釈できないイベントは読み飛ばし、続きを処理する", async () => {
    const body = "data: {壊れた\n\n" + sseText([event(DOC, "STOP")]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { headers: sseHeaders })));
    const { units, onUnit } = collect();

    await generateArtifact({ ...options, onUnit });

    expect(units).toEqual([FIRST, SECOND]);
  });

  it("解釈できないイベントは、途中でも終端でも、同じく読み飛ばす（#95。以前は、終端だけ失敗にしていた）", async () => {
    const body = sseText([event(DOC, "STOP")]) + "data: {壊れた";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { headers: sseHeaders })));
    const { units, onUnit } = collect();

    await generateArtifact({ ...options, onUnit });

    expect(units).toEqual([FIRST, SECOND]);
  });

  it.each(["null", "123", "true", '"文字列"', "[]"])(
    "JSON でもオブジェクトでないイベント（data: %s）は、先頭・途中・終端のどこでも読み飛ばす（#116）",
    async (value) => {
      const skipped = `data: ${value}\n\n`;
      const body =
        skipped +
        sseText([event(FIRST)]) +
        skipped +
        sseText([event(SECOND + TAIL, "STOP")]) +
        `data: ${value}`; // 区切りの空行がない終端（flushSseEvents の経路）
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { headers: sseHeaders })));
      const { units, onUnit } = collect();

      const result = await generateArtifact({ ...options, onUnit });

      expect(units).toEqual([FIRST, SECOND]);
      expect(result).toEqual({ streamed: true, tail: TAIL, truncated: false });
    },
  );

  it("単位を渡した後に接続が切れたら、「途切れた」と伝える（接続できなかったのではない）", async () => {
    const encoder = new TextEncoder();
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls === 1) controller.enqueue(encoder.encode(sseText([event(FIRST)])));
        else controller.error(new TypeError("network error")); // 1 回目を読んだ後に、切れる
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream, { headers: sseHeaders })));
    const { units, onUnit } = collect();

    const error = await rejection(generateArtifact({ ...options, onUnit }));

    expect(units).toEqual([FIRST]);
    expect(error).toMatchObject({ code: "API_ERROR" });
    expect(error.message).toMatch(/途中で途切れ/);
  });

  it("onUnit が投げたエラーは、そのまま伝わり（API_ERROR にならず）、通信も打ち切られる", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sseResponse([event(DOC, "STOP")]));
    vi.stubGlobal("fetch", fetchMock);
    const failure = new Error("表示に失敗");

    const error = await rejection(
      generateArtifact({
        ...options,
        onUnit: () => {
          throw failure;
        },
      }),
    );

    expect(error).toBe(failure);
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].signal?.aborted).toBe(true);
  });

  it("単位を受け取っている最中に中止されると、JobCancelledError", async () => {
    const encoder = new TextEncoder();
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        body = controller;
        controller.enqueue(encoder.encode(sseText([event(FIRST)]))); // 以降は、届かないまま待つ
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        // 実際の fetch と同じく、通信を打ち切ると、読み込み中の本文が AbortError で失敗する
        init.signal?.addEventListener("abort", () => body.error(new DOMException("aborted", "AbortError")));
        return Promise.resolve(new Response(stream, { headers: sseHeaders }));
      }),
    );
    const controller = new AbortController();
    const { units, onUnit } = collect();

    const result = rejection(generateArtifact({ ...options, signal: controller.signal, onUnit }));
    await vi.waitFor(() => expect(units).toEqual([FIRST]));
    controller.abort();

    expect(await result).toBeInstanceOf(JobCancelledError);
  });
});

describe("generateArtifact（逐次）の受信の上限", () => {
  // 上限は小さくして、すばやく確かめる（既定値は constants.ts）
  const small = { pendingChars: 2_000, responseChars: 2_000 };

  it("区切りも含めて一度に届いた大きなイベントは JSON の解釈前に拒否する", async () => {
    const oversized = `data: ${"x".repeat(small.pendingChars)}\n\n`;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(oversized, { headers: sseHeaders })));
    const { onUnit } = collect();
    const error = await rejection(generateArtifact({ ...options, onUnit, sizeLimits: small }));
    expect(error.message).toMatch(/大きすぎる/);
  });

  it("区切りの空行が届かないまま、大きなデータが続いたら、上限で中断する", async () => {
    // 1 つのイベントが、終わらないまま 1 万字を超える（区切りの空行が来ない）
    const endless = `data: {"candidates":[{"content":{"parts":[{"text":"${"あ".repeat(10_000)}`;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(endless, { headers: sseHeaders })));
    const { onUnit } = collect();

    const error = await rejection(generateArtifact({ ...options, onUnit, sizeLimits: small }));

    expect(error).toMatchObject({ code: "API_ERROR" });
    expect(error.message).toMatch(/大きすぎる/);
  });

  it("本文の累計が上限を超えたとき、単位がなければ、エラー（API_ERROR）", async () => {
    const events = [event("<p>" + "あ".repeat(1_500) + "</p>"), event("い".repeat(1_500))];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse(events)));
    const { onUnit } = collect();

    const error = await rejection(generateArtifact({ ...options, onUnit, sizeLimits: { ...small, pendingChars: 1_000_000 } }));

    expect(error).toMatchObject({ code: "API_ERROR" });
    expect(error.message).toMatch(/大きすぎる/);
  });

  it("本文の累計が上限を超えたとき、単位を届けていれば、そこまでを表示して「打ち切り」にする", async () => {
    // 完結した単位のあと、上限を超える続き（書きかけの <script> など）が来る
    const events = [event(FIRST), event(`<section><p>${"い".repeat(2_500)}`)];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse(events)));
    const { units, onUnit } = collect();

    const result = streamedOf(await generateArtifact({ ...options, onUnit, sizeLimits: { ...small, pendingChars: 1_000_000 } }));

    expect(units).toEqual([FIRST]);
    expect(result.truncated).toBe(true);
    expect(result.tail).toBe(""); // 書きかけの残りは、捨てる
  });

  it("SSE ではない応答（全体が 1 つの JSON）も、申告された大きさが上限を超えるなら、読まずに中断する", async () => {
    const body = JSON.stringify(event("あ".repeat(100)));
    const response = new Response(body, { headers: { "content-type": "application/json", "content-length": String(small.responseChars * 4 + 1) } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    const { onUnit } = collect();

    const error = await rejection(generateArtifact({ ...options, onUnit, sizeLimits: small }));

    expect(error).toMatchObject({ code: "API_ERROR" });
    expect(response.bodyUsed).toBe(false);
  });

  it("Content-Length は UTF-8 のバイト数。文字数の上限以下の日本語（1 文字 3 バイト）は、読まずに中断しない", async () => {
    const text = "あ".repeat(small.responseChars - 100);
    const body = JSON.stringify({ candidates: [{ content: { parts: [{ text: `<p>${text}</p>` }] }, finishReason: "STOP" }] });
    const bytes = new TextEncoder().encode(body).length;
    expect(bytes).toBeGreaterThan(small.responseChars); // バイト数は、文字数の上限を超えている
    const response = new Response(body, { headers: { "content-type": "application/json", "content-length": String(bytes) } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    const { onUnit } = collect();

    const result = await generateArtifact({ ...options, onUnit, sizeLimits: small });

    expect(result.streamed).toBe(false);
  });

  it("SSE ではない応答が、申告なしに大きければ、読み切らずに打ち切って中断する（#105）", async () => {
    const { response, state } = oversizedResponse(500, 1_000, { "content-type": "application/json" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    const { onUnit } = collect();

    const error = await rejection(generateArtifact({ ...options, onUnit, sizeLimits: small }));

    expect(error).toMatchObject({ code: "API_ERROR" });
    expect(error.message).toMatch(/大きすぎる/);
    expect(state.cancelled).toBe(true);
    expect(state.pulls).toBe(5); // 500 字 × 5 回で、上限（2,000 字）を超える。残りは読まない
  });

  it("通常の大きさの応答は、既定の上限で、そのまま通る（上限が、ふつうの生成を妨げない）", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([event(DOC, "STOP")])));
    const { units, onUnit } = collect();

    const result = streamedOf(await generateArtifact({ ...options, onUnit }));

    expect(units).toEqual([FIRST, SECOND]);
    expect(result.truncated).toBe(false);
  });

  it("最初の節が閉じるまでは全文を返せるようにし、閉じたら残りだけを返す", async () => {
    const start = "<head></head><section>";
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(sseResponse([event(start), event("本文", "STOP")]))
      .mockResolvedValueOnce(sseResponse([event(start), event("本文</section>"), event(TAIL, "STOP")]));
    vi.stubGlobal("fetch", fetchMock);
    const { units, onUnit } = collect();

    const fallback = await generateArtifact({ ...options, onUnit });
    expect(units).toEqual([]);
    expect(fallback).toEqual({ streamed: false, html: start + "本文" });

    const streamed = await generateArtifact({ ...options, onUnit });
    expect(units).toEqual([start + "本文</section>"]);
    expect(streamed).toEqual({ streamed: true, tail: TAIL, truncated: false });
  });
});

describe("generateArtifact（逐次）の待ち時間", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // 指定の間隔で、SSE のイベントを 1 つずつ流す。最後まで流したら閉じる（hang なら、閉じずに止まる）。
  // 実際の fetch と同じく、通信を打ち切ると、読み込み中の本文が AbortError で失敗する。
  function timedFetch(steps: { delay: number; text: string; finish?: string; thought?: boolean }[], end: "close" | "hang" = "close") {
    return vi.fn((_url: string, init: RequestInit) => {
      const encoder = new TextEncoder();
      let index = 0;
      let failed = false;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          init.signal?.addEventListener("abort", () => {
            failed = true;
            controller.error(new DOMException("aborted", "AbortError"));
          });
        },
        async pull(controller) {
          if (index >= steps.length) {
            if (end === "close") controller.close();
            else await new Promise(() => undefined);
            return;
          }
          const step = steps[index++]!;
          await new Promise((resolve) => setTimeout(resolve, step.delay));
          if (!failed) {
            const body = event(step.text, step.finish);
            if (step.thought) (body.candidates[0]!.content.parts[0] as { thought?: boolean }).thought = true;
            controller.enqueue(encoder.encode(sseText([body])));
          }
        },
      });
      return Promise.resolve(new Response(stream, { headers: sseHeaders }));
    });
  }

  const limits = { firstResponseMs: 1_000, idleMs: 1_000, totalMs: 10_000 };

  it("届き続けていれば、最初の応答の待ちを過ぎても打ち切らない（以前は全体で 1 本の待ちだった）", async () => {
    vi.useFakeTimers();
    // 0.8 秒ごとに届き、全体で約 3.2 秒（最初の応答の待ち 1 秒・途切れの待ち 1 秒より長いが、間は 1 秒未満）
    vi.stubGlobal(
      "fetch",
      timedFetch([
        { delay: 800, text: FIRST.slice(0, 50) },
        { delay: 800, text: FIRST.slice(50) },
        { delay: 800, text: SECOND },
        { delay: 800, text: TAIL, finish: "STOP" },
      ]),
    );
    const { units, onUnit } = collect();

    const result = generateArtifact({ ...options, onUnit, timeouts: limits });
    await vi.advanceTimersByTimeAsync(4_000);

    expect(await result).toEqual({ streamed: true, tail: TAIL, truncated: false });
    expect(units).toEqual([FIRST, SECOND]);
  });

  it("届き始めた後に、途切れの待ちより長く止まったら TIMEOUT（単位を渡していても、通信の失敗として扱う）", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", timedFetch([{ delay: 100, text: FIRST }], "hang"));
    const { units, onUnit } = collect();

    const result = rejection(generateArtifact({ ...options, onUnit, timeouts: limits }));
    await vi.advanceTimersByTimeAsync(1_200);

    const error = await result;
    expect(units).toEqual([FIRST]);
    expect(error).toMatchObject({ code: "TIMEOUT", message: expect.stringMatching(/1 秒以上止まった/) });
  });

  it("思考パートが届いている間は、最初の応答の待ちのまま（途切れの待ちに張り替えない）。本文が届いてから張り替える", async () => {
    vi.useFakeTimers();
    const think = { first: 3_000, idle: 1_000, total: 10_000 };
    // 思考パートが 1.5 秒おきに届く（途切れの待ち 1 秒より長い）。本文は 4 秒後に届く（最初の応答の待ち 3 秒より長いと失敗）
    vi.stubGlobal(
      "fetch",
      timedFetch([
        { delay: 800, text: "考え中", thought: true },
        { delay: 1_500, text: "まだ考え中", thought: true },
        { delay: 600, text: FIRST },
        { delay: 100, text: SECOND + TAIL, finish: "STOP" },
      ]),
    );
    const { units, onUnit } = collect();

    const result = generateArtifact({
      ...options,
      onUnit,
      timeouts: { firstResponseMs: think.first, idleMs: think.idle, totalMs: think.total },
    });
    await vi.advanceTimersByTimeAsync(3_500);

    expect(await result).toMatchObject({ streamed: true, truncated: false });
    expect(units).toEqual([FIRST, SECOND]);
  });

  it("思考パートだけが続いて本文が来ないときは、最初の応答の待ちで TIMEOUT", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", timedFetch(Array.from({ length: 10 }, () => ({ delay: 200, text: "考え中", thought: true }))));
    const { onUnit } = collect();

    const result = rejection(generateArtifact({ ...options, onUnit, timeouts: limits }));
    await vi.advanceTimersByTimeAsync(1_100);

    expect(await result).toMatchObject({ code: "TIMEOUT", message: expect.stringMatching(/1 秒以内に始まりませんでした/) });
  });

  it("finishReason が FINISH_REASON_UNSPECIFIED でも、正常終了として扱う", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([event(DOC, "FINISH_REASON_UNSPECIFIED")])));
    const { units, onUnit } = collect();

    const result = streamedOf(await generateArtifact({ ...options, onUnit }));

    expect(units).toEqual([FIRST, SECOND]);
    expect(result.truncated).toBe(false);
  });

  it("全体の上限に達したとき、単位を渡していれば、そこまでで「打ち切り」として返す（書きかけの残りは捨てる）", async () => {
    vi.useFakeTimers();
    // 途切れずに届き続けるが、全体の上限（10 秒）を超える
    const steps = [{ delay: 500, text: FIRST }, ...Array.from({ length: 40 }, () => ({ delay: 500, text: "<section><p>" }))];
    vi.stubGlobal("fetch", timedFetch(steps));
    const { units, onUnit } = collect();

    const result = generateArtifact({ ...options, onUnit, timeouts: limits });
    await vi.advanceTimersByTimeAsync(10_500);

    expect(await result).toEqual({ streamed: true, tail: "", truncated: true });
    expect(units).toEqual([FIRST]);
  });

  it("全体の上限に達したとき、単位がまだなければ TIMEOUT（表示するものがない）", async () => {
    vi.useFakeTimers();
    const steps = Array.from({ length: 40 }, () => ({ delay: 500, text: "<p>単位にならない</p>" }));
    vi.stubGlobal("fetch", timedFetch(steps));
    const { units, onUnit } = collect();

    const result = rejection(generateArtifact({ ...options, onUnit, timeouts: limits }));
    await vi.advanceTimersByTimeAsync(10_500);

    expect(units).toEqual([]);
    expect(await result).toMatchObject({ code: "TIMEOUT", message: expect.stringMatching(/10 秒を超えた/) });
  });

  // SSE でない応答（JSON の配列）を、5 つに分けて、指定の間隔で送る（#315）。中止の信号で、流れも失敗させる。
  function jsonArrayFetch(intervalMs: number) {
    const parts = ["<main>", "<section>", "Test", "</section>", "</main>"].map((text, i) =>
      JSON.stringify(event(text, i === 4 ? "STOP" : undefined)));
    return vi.fn(async (_url: string, init: RequestInit) => {
      const signal = init.signal as AbortSignal;
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          signal.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")), { once: true });
          let index = 0;
          const send = (): void => {
            if (signal.aborted) return;
            const head = index === 0 ? "[" : ",";
            controller.enqueue(encoder.encode(head + parts[index] + (index === 4 ? "]" : "")));
            index += 1;
            if (index === parts.length) controller.close();
            else setTimeout(send, intervalMs);
          };
          send();
        },
      });
      return new Response(stream, { headers: { "content-type": "application/json" } });
    });
  }

  it("SSE でない応答も、データが届き続けていれば、途切れの待ちで打ち切らない（#315）", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", jsonArrayFetch(90));

    const pending = generateArtifact({ ...options, timeouts: { firstResponseMs: 1_000, idleMs: 260, totalMs: 3_000 } });
    await vi.advanceTimersByTimeAsync(500);

    await expect(pending).resolves.toEqual({ streamed: false, html: "<main><section>Test</section></main>" });
  });

  it("SSE でない応答が、途切れの待ちより長く止まったら TIMEOUT（#315）", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", jsonArrayFetch(350));

    const pending = rejection(generateArtifact({ ...options, timeouts: { firstResponseMs: 1_000, idleMs: 260, totalMs: 3_000 } }));
    await vi.advanceTimersByTimeAsync(500);

    await expect(pending).resolves.toMatchObject({ code: "TIMEOUT" });
  });

  it.each([
    ["JSON", () => new Response(JSON.stringify(event("A < B のとき小さい。", "STOP")), { headers: { "content-type": "application/json" } })],
    ["SSE", () => sseResponse([event("A < B のとき小さい。", "STOP")])],
  ])("%s の応答が「<」を含むだけの平文なら API_ERROR（#326）", async (_name, response) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response()));
    const { units, onUnit } = collect();

    const error = await rejection(generateArtifact({ ...options, onUnit }));

    expect(error).toMatchObject({ code: "API_ERROR", message: "Gemini の応答が HTML ではありませんでした。" });
    expect(units).toEqual([]);
  });

  it("中止は、待ち時間より優先する（打ち切られた通信は、タイムアウトに見えるため）", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", timedFetch([{ delay: 100, text: FIRST }], "hang"));
    const controller = new AbortController();
    const { onUnit } = collect();

    const result = rejection(generateArtifact({ ...options, onUnit, signal: controller.signal, timeouts: limits }));
    await vi.advanceTimersByTimeAsync(500);
    controller.abort();
    await vi.advanceTimersByTimeAsync(2_000);

    expect(await result).toBeInstanceOf(JobCancelledError);
  });

  it("既定の待ち時間は、最初の応答 60 秒・途切れ 30 秒・全体 180 秒", async () => {
    const constants = await import("../shared/constants");
    expect(constants.API_FIRST_RESPONSE_TIMEOUT_MS).toBe(60_000);
    expect(constants.API_IDLE_TIMEOUT_MS).toBe(30_000);
    expect(constants.API_TOTAL_TIMEOUT_MS).toBe(180_000);
  });
});

it("大文字混じりの Content-Type でも逐次表示する", async () => {
  const response = sseResponse([event(DOC, "STOP")]);
  response.headers.set("Content-Type", "Text/Event-Stream; charset=utf-8");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
  const { units, onUnit } = collect();
  await generateArtifact({ ...options, onUnit });
  expect(units).toEqual([FIRST, SECOND]);
});
