// scripts/strictArgs.mjs（CLI の引数の、厳格な解釈。#271）。
import { describe, expect, it } from "vitest";
import { parseStrictArgs } from "./strictArgs.mjs";

const OPTIONS = { count: { type: "string" }, flag: { type: "boolean" } };

describe("parseStrictArgs", () => {
  it("値（= の形と、空白区切りの形）・フラグ・位置引数を読む", () => {
    for (const argv of [["--count=3", "--flag", "a", "b"], ["a", "--count", "3", "b", "--flag"]]) {
      const { values, positionals } = parseStrictArgs(argv, OPTIONS);
      expect({ ...values }).toEqual({ count: "3", flag: true });
      expect(positionals).toEqual(["a", "b"]);
    }
  });

  it.each([[["--unknown"]], [["--count"]], [["--count", "--flag"]], [["--flag=1"]]])("正しくない指定は、エラーにする: %j", (argv) => {
    expect(() => parseStrictArgs(argv, OPTIONS)).toThrow(/引数が正しくありません/);
  });

  it.each([
    [["--count=1", "--count=2"], "count"],
    [["--count", "1", "a", "--count=1"], "count"], // 同じ値でも、書き方が違っても、重複
    [["--flag", "--flag"], "flag"],
  ])("重複は、黙って後のほうを使わず、エラーにする: %j", (argv, name) => {
    expect(() => parseStrictArgs(argv, OPTIONS)).toThrow(`--${name} の指定が重複しています`);
  });

  it("位置引数の繰り返しと、-- の後ろの、オプションの形の文字列は、重複ではない", () => {
    expect(parseStrictArgs(["a", "a"], OPTIONS).positionals).toEqual(["a", "a"]);
    expect(parseStrictArgs(["--flag", "--", "--flag"], OPTIONS).positionals).toEqual(["--flag"]);
  });
});
