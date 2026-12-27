// scripts/measureArgs.mjs（計測の引数の解釈と、URL の検証。#23）。
import { describe, expect, it } from "vitest";
import { MAX_RUNS, hostPatternOf, isSameOrigin, parseMeasureArgs, validatePageUrl } from "./measureArgs.mjs";

describe("parseMeasureArgs", () => {
  it("既定の値", () => {
    expect(parseMeasureArgs(["https://example.com/a"])).toEqual({
      runs: 1,
      model: null,
      scheme: "light",
      envFile: null,
      mock: null,
      check: false,
      urls: ["https://example.com/a"],
    });
  });

  it("= の形と、空白区切りの形の、どちらでも値を受け取る（空白区切りの値を、URL と取り違えない）", () => {
    const a = parseMeasureArgs(["--runs=3", "--scheme=dark", "--model=gemini-flash-latest", "https://example.com/"]);
    const b = parseMeasureArgs(["--runs", "3", "--scheme", "dark", "--model", "gemini-flash-latest", "https://example.com/"]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ runs: 3, scheme: "dark", model: "gemini-flash-latest", urls: ["https://example.com/"] });
  });

  it("--mock・--check（URL は省ける）", () => {
    expect(parseMeasureArgs(["--mock=e2e/fixtures/sample-artifact.html", "--check"])).toMatchObject({
      mock: "e2e/fixtures/sample-artifact.html",
      check: true,
      urls: [],
    });
  });

  it.each([
    [["--unknown=1"], /引数が正しくありません/],
    [["--runs"], /引数が正しくありません/],
    [["--runs", "--check"], /引数が正しくありません/], // 値の欠け（次のオプションを値にしない）
    [["--check=false"], /引数が正しくありません/],
    [["--runs=1", "--runs=2"], /--runs の指定が重複/], // 黙って、後のほうを使わない（#271）
    [["--mock=a.html", "--mock", "a.html"], /--mock の指定が重複/],
    [["--check", "--check"], /--check の指定が重複/],
    [["--runs="], /--runs の値が空/],
    [["--runs=0"], /1〜/],
    [["--runs=abc"], /整数/],
    [["--runs=1.5"], /整数/],
    [[`--runs=${MAX_RUNS + 1}`], /1〜/],
    [["--scheme=dakr"], /light か dark/],
    [["--model=../../x"], /--model の名前/],
    [["--model= "], /--model の値が空/],
    [["--env-file="], /--env-file の値が空/],
    [["--mock=a.html", "--env-file=.env"], /--env-file は指定できません/],
    [["example.com"], /URL として解釈できません/],
    [["file:///etc/passwd"], /http・https/],
    [["javascript:alert(1)"], /http・https/],
    [["https://user:pass@example.com/"], /ユーザー名・パスワード/],
  ])("正しくない指定は、エラーにする: %j", (argv, message) => {
    expect(() => parseMeasureArgs(argv)).toThrow(message);
  });

  it("URL は、正規化して返す", () => {
    expect(parseMeasureArgs(["HTTPS://Example.COM"]).urls).toEqual(["https://example.com/"]);
  });
});

describe("validatePageUrl・hostPatternOf・isSameOrigin", () => {
  it("http・https の URL だけ", () => {
    expect(validatePageUrl("http://127.0.0.1:8080/x?y=1")).toBe("http://127.0.0.1:8080/x?y=1");
    expect(() => validatePageUrl("ftp://example.com/")).toThrow();
    expect(() => validatePageUrl("chrome://settings")).toThrow();
  });

  it("ホスト権限は、計測するページのホストだけ（ポートは書かない＝すべてのポート）", () => {
    expect(hostPatternOf("https://example.com/a/b?c")).toBe("https://example.com/*");
    expect(hostPatternOf("http://127.0.0.1:5173/")).toBe("http://127.0.0.1/*");
  });

  it("同じオリジンか（リダイレクトで、別のオリジンへ移っていないか）", () => {
    expect(isSameOrigin("https://example.com/a", "https://example.com/b?x")).toBe(true);
    expect(isSameOrigin("https://example.com/", "http://example.com/")).toBe(false);
    expect(isSameOrigin("https://example.com/", "https://example.com:8443/")).toBe(false);
    expect(isSameOrigin("https://example.com/", "http://127.0.0.1:3000/admin")).toBe(false);
    expect(isSameOrigin("https://example.com/", "chrome-error://chromewebdata/")).toBe(false);
    expect(isSameOrigin("https://example.com/", "not a url")).toBe(false);
  });
});
