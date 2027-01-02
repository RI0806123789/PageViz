// 一括の表示に使う HTML の検証（toBulkHtml。#329）。応答の全体を 1 つで受け取った場合と、本文が複数のチャンクに
// 分かれて届いた場合で、結果が同じになることを確かめる。
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateArtifact } from "./gemini";
import { GeminiError, parseGeminiResponse, toBulkHtml } from "./geminiResponse";

const options = { apiKey: "test-key", model: "m", page: { title: "題", url: "https://example.com/", text: "本文", truncated: false } };

interface Part {
  text: string;
  thought?: boolean;
}

const body = (parts: Part[], finishReason?: string) => ({
  candidates: [{ content: { parts }, ...(finishReason ? { finishReason } : {}) }],
});

const whole = (parts: Part[], finishReason: string) =>
  new Response(JSON.stringify(body(parts, finishReason)), { headers: { "content-type": "application/json" } });

// パートごとに 1 チャンクにする。終了理由は、最後のチャンクだけが持つ。
const chunked = (parts: Part[], finishReason: string) =>
  new Response(
    parts.map((part, i) => `data: ${JSON.stringify(body([part], i === parts.length - 1 ? finishReason : undefined))}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

async function generate(response: Response) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
  return generateArtifact({ ...options, onUnit: () => {} });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("一括の表示の検証: 全体の応答と、分かれて届いた応答", () => {
  it.each([
    ["前後の空白", [{ text: " \n<!doctype html>" }, { text: "<p>a</p>\n " }], "<!doctype html><p>a</p>"],
    ["思考パート", [{ text: "<p>考え中</p>", thought: true }, { text: "<p>a</p>" }], "<p>a</p>"],
    ["分かれて届くコードフェンス", [{ text: "```ht" }, { text: "ml\n<p>a</p>\n``" }, { text: "`" }], "<p>a</p>"],
  ])("%s", async (_name, parts, html) => {
    expect(parseGeminiResponse(body(parts, "STOP"))).toBe(html);
    for (const response of [whole(parts, "STOP"), chunked(parts, "STOP")]) {
      await expect(generate(response)).resolves.toEqual({ streamed: false, html });
    }
  });

  it.each([
    ["空白だけの本文", [{ text: " " }, { text: "\n " }], "STOP", /受け取れませんでした（STOP）/],
    ["思考パートだけ", [{ text: "<p>考え中</p>", thought: true }], "STOP", /受け取れませんでした（STOP）/],
    ["MAX_TOKENS", [{ text: "<p>途" }, { text: "中" }], "MAX_TOKENS", /打ち切られ/],
    ["HTML でない本文", [{ text: "申し訳" }, { text: "ありません" }], "STOP", /HTML ではありません/],
  ])("%s は、同じエラー", async (_name, parts, finishReason, message) => {
    expect(() => parseGeminiResponse(body(parts, finishReason))).toThrow(message);
    for (const response of [whole(parts, finishReason), chunked(parts, finishReason)]) {
      await expect(generate(response)).rejects.toMatchObject({ code: "API_ERROR", message: expect.stringMatching(message) });
    }
  });
});

describe("toBulkHtml", () => {
  it("異常な終了理由は、本文があってもエラー", () => {
    expect(() => toBulkHtml("<p>a</p>", "SAFETY")).toThrow(GeminiError);
    expect(() => toBulkHtml("<p>a</p>", "SAFETY")).toThrow(/SAFETY/);
  });

  it("終了理由がなければ、空の本文の文言に、かっこを付けない", () => {
    expect(() => toBulkHtml("", undefined)).toThrow("Gemini から結果を受け取れませんでした。");
  });
});
