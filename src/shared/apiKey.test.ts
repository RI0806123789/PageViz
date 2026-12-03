import { describe, expect, it } from "vitest";
import { INVALID_API_KEY_FORMAT_MESSAGE, isValidApiKeyFormat } from "./apiKey";

describe("isValidApiKeyFormat", () => {
  it("印字可能な ASCII だけのキーは、ヘッダーにできる", () => {
    expect(isValidApiKeyFormat("dummy-api-key_0123456789")).toBe(true);
    expect(isValidApiKeyFormat("k")).toBe(true);
  });

  it("全角文字・途中の空白・改行・制御文字・空は、ヘッダーにできない", () => {
    for (const bad of ["キー", "ab cd", "ab\ncd", "ab\tcd", "ab\u0000cd", "ab\u00e9cd", "", " "]) {
      expect([bad, isValidApiKeyFormat(bad)]).toEqual([bad, false]);
    }
  });

  it("文字列でない値は、ヘッダーにできない", () => {
    for (const bad of [undefined, null, 1, {}, ["a"]]) expect(isValidApiKeyFormat(bad)).toBe(false);
  });

  it("利用者への案内は、原因（空白・全角文字）を示す", () => {
    expect(INVALID_API_KEY_FORMAT_MESSAGE).toMatch(/空白|全角/);
  });
});
