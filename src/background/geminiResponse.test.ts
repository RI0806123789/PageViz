// 応答の検証と読み取り（通信なし）。parseGeminiResponse は gemini.test.ts、通信と合わせた動きは geminiStream.test.ts が確かめる。
import { describe, expect, it } from "vitest";
import { GeminiError, checkFinished, parseEventChunk, parseWholeBody, readChunk, requireChunk } from "./geminiResponse";
import * as gemini from "./gemini";

describe("公開 API の入り口（#262）", () => {
  it("GeminiError は、gemini.ts から読んでも同じクラス（instanceof の判定がずれない）", () => {
    expect(gemini.GeminiError).toBe(GeminiError);
  });
});

describe("parseWholeBody・requireChunk（SSE でない応答）", () => {
  it("1 つのオブジェクトも、配列も、チャンクの並びとして読む", () => {
    expect(parseWholeBody('{"a":1}')).toEqual([{ a: 1 }]);
    expect(parseWholeBody('[{"a":1},{"a":2}]')).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it.each(["<html>", "null", "1", '"文字列"'])("不正な JSON・オブジェクトでも配列でもない値（%s）は、API_ERROR", (raw) => {
    expect(() => parseWholeBody(raw)).toThrow(GeminiError);
  });

  it("要素の確かめは、1 つずつ行う（後ろの要素が不正でも、前の要素は読める）", () => {
    const [first, second] = parseWholeBody('[{"a":1},null]');
    expect(requireChunk(first)).toEqual({ a: 1 });
    expect(() => requireChunk(second)).toThrow(/不正な形式/);
  });
});

describe("parseEventChunk（SSE のイベント）", () => {
  it("オブジェクトなら、そのまま返す", () => {
    expect(parseEventChunk('{"candidates":[]}')).toEqual({ candidates: [] });
  });

  it.each(["{壊れた", "", "null", "123", "[]"])("解釈できない値（%s）は null（読み飛ばす）", (data) => {
    expect(parseEventChunk(data)).toBeNull();
  });
});

describe("readChunk", () => {
  it.each([NaN, Infinity, -1, 99, 400.5, 600])("不正なエラーコード %s は HTTP 500 として扱う", (code) => {
    expect(() => readChunk({ error: { code } }, [])).toThrow(/HTTP 500/);
  });

  it("思考パートを除いた本文の差分と、finishReason を返す", () => {
    const parts = [{ text: "考え中", thought: true }, { text: "<p>" }, { text: "本文" }];
    expect(readChunk({ candidates: [{ content: { parts }, finishReason: "STOP" }] }, [])).toEqual({
      delta: "<p>本文",
      finishReason: "STOP",
    });
  });

  it("本文も finishReason もなければ、空文字と undefined", () => {
    expect(readChunk({}, [])).toEqual({ delta: "", finishReason: undefined });
    expect(readChunk({ candidates: [{ finishReason: "" }] }, [])).toEqual({ delta: "", finishReason: undefined });
  });

  it("途中で返されたエラーは API_ERROR にし、渡した秘密の値を伏せる", () => {
    const secret = ["dummy", "secret", "value"].join("-");
    const failure = { error: { code: 429, message: `quota ${secret}` } };
    expect(() => readChunk(failure, [secret])).toThrow(/利用上限.*quota \*\*\*/);
  });

  it("入力のブロックは API_ERROR", () => {
    expect(() => readChunk({ promptFeedback: { blockReason: "SAFETY" } }, [])).toThrow(/SAFETY/);
  });
});

describe("checkFinished", () => {
  it.each(["STOP", "FINISH_REASON_UNSPECIFIED", "MAX_TOKENS"])("%s は通す", (reason) => {
    expect(() => checkFinished(reason, true)).not.toThrow();
  });

  it("異常な finishReason は、本文の有無によらず API_ERROR", () => {
    expect(() => checkFinished("SAFETY", true)).toThrow(/SAFETY/);
    expect(() => checkFinished("SAFETY", false)).toThrow(/SAFETY/);
  });

  it("本文が届いたのに finishReason がなければ、途切れとして API_ERROR。本文がなければ通す", () => {
    expect(() => checkFinished(undefined, true)).toThrow(/途中で途切れ/);
    expect(() => checkFinished(undefined, false)).not.toThrow();
  });
});
