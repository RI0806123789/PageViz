// e2e/helpers/runArgs.mjs（run-all.mjs の引数の解釈。#51）。
import { describe, expect, it } from "vitest";
import { DEFAULT_TIMEOUT_SECONDS, MAX_RETRIES, MAX_TIMEOUT_SECONDS, parseRunArgs } from "./runArgs.mjs";

const SUITES = ["extension", "ui", "draw", "theme"];

describe("parseRunArgs", () => {
  it("引数なしなら、すべてのスイートを、既定の設定で走らせる", () => {
    expect(parseRunArgs([], SUITES)).toEqual({
      list: false,
      retries: 0,
      timeoutMs: DEFAULT_TIMEOUT_SECONDS * 1000,
      selected: SUITES,
    });
  });

  it("スイート名を指定すると、そのスイートだけを、実行の順で走らせる（重複は 1 つ）", () => {
    expect(parseRunArgs(["theme", "ui", "theme"], SUITES).selected).toEqual(["ui", "theme"]);
  });

  it("--retry・--timeout を、整数として読む。空白区切りの値も受け取る（スイート名として扱わない）", () => {
    const result = parseRunArgs(["draw", "--retry=2", "--timeout", "120"], SUITES);
    expect(result).toMatchObject({ retries: 2, timeoutMs: 120_000, selected: ["draw"] });
  });

  it("--list", () => {
    expect(parseRunArgs(["--list"], SUITES).list).toBe(true);
  });

  it("知らないオプションは、黙って無視せず、エラーにする（打ち間違い）", () => {
    expect(() => parseRunArgs(["--retyr=1"], SUITES)).toThrow(/引数が正しくありません/);
    expect(() => parseRunArgs(["-r"], SUITES)).toThrow(/引数が正しくありません/);
  });

  it("値の欠けた --retry・--timeout は、エラー", () => {
    expect(() => parseRunArgs(["--retry"], SUITES)).toThrow(/引数が正しくありません/);
    expect(() => parseRunArgs(["--timeout"], SUITES)).toThrow(/引数が正しくありません/);
  });

  it("同じオプションの重複は、黙って後のほうを使わず、エラーにする（#271）", () => {
    expect(() => parseRunArgs(["--retry=1", "--retry=2"], SUITES)).toThrow(/--retry の指定が重複/);
    expect(() => parseRunArgs(["--timeout=60", "ui", "--timeout", "60"], SUITES)).toThrow(/--timeout の指定が重複/);
    expect(() => parseRunArgs(["--list", "--list"], SUITES)).toThrow(/--list の指定が重複/);
  });

  it("--retry・--timeout が、整数でない・空・範囲外なら、黙って既定値にせず、エラーにする", () => {
    expect(() => parseRunArgs(["--retry=abc"], SUITES)).toThrow(/--retry は/);
    expect(() => parseRunArgs(["--retry="], SUITES)).toThrow(/--retry は/);
    expect(() => parseRunArgs(["--retry=-1"], SUITES)).toThrow(/--retry は/);
    expect(() => parseRunArgs(["--retry=1.5"], SUITES)).toThrow(/--retry は/);
    expect(() => parseRunArgs([`--retry=${MAX_RETRIES + 1}`], SUITES)).toThrow(/--retry は/);
    expect(() => parseRunArgs(["--timeout=0"], SUITES)).toThrow(/--timeout は/);
    expect(() => parseRunArgs([`--timeout=${MAX_TIMEOUT_SECONDS + 1}`], SUITES)).toThrow(/--timeout は/);
  });

  it("上限の値は、受け付ける。--retry=0 は、再実行しない", () => {
    expect(parseRunArgs([`--retry=${MAX_RETRIES}`], SUITES).retries).toBe(MAX_RETRIES);
    expect(parseRunArgs(["--retry=0"], SUITES).retries).toBe(0);
    expect(parseRunArgs([`--timeout=${MAX_TIMEOUT_SECONDS}`], SUITES).timeoutMs).toBe(MAX_TIMEOUT_SECONDS * 1000);
  });

  it("知らないスイート名は、使えるものを示して、エラーにする", () => {
    expect(() => parseRunArgs(["ui", "nothing"], SUITES)).toThrow(/知らないスイート: nothing（使えるもの: extension, ui, draw, theme）/);
  });
});
