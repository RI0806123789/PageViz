import { describe, expect, it } from "vitest";
import { MAX_PAGE_CHARS, MAX_PAGE_TITLE_CHARS, MAX_PAGE_URL_CHARS } from "./constants";
import { isSupportedUrl, sanitizePage, sanitizeTitle, sanitizeUrl } from "./pageMeta";

describe("isSupportedUrl", () => {
  it.each(["https://example.com/a", "http://localhost:3000/"])("%s は対象", (url) => {
    expect(isSupportedUrl(url)).toBe(true);
  });

  it.each([
    "chrome://version",
    "chrome-extension://abc/popup.html",
    "about:blank",
    "file:///C:/a.html",
    "https://chromewebstore.google.com/detail/x",
    "https://chromewebstore.google.com",
    "http://chromewebstore.google.com/detail/x",
    "https://chrome.google.com/webstore/detail/x",
    "http://chrome.google.com/webstore",
    "",
    undefined,
  ])("%s は対象外", (url) => {
    expect(isSupportedUrl(url)).toBe(false);
  });
});

describe("sanitizePage（サービスワーカーでの再整形）", () => {
  const base = { title: "題", url: "https://example.com/a", text: "本文", truncated: false };

  it("整っている抽出結果は、変えない", () => {
    expect(sanitizePage(base)).toEqual(base);
  });

  it("タイトル・URL を整え、本文はそのまま", () => {
    const page = sanitizePage({ ...base, title: " 題\n名 ", url: "https://u:p@example.com/a#t=SECRET" });
    expect(page).toEqual({ ...base, title: "題 名", url: "https://example.com/a" });
  });

  it("本文が上限を超えていたら切って、truncated を立てる（サロゲートペアを途中で切らない）", () => {
    const page = sanitizePage({ ...base, text: "あ".repeat(MAX_PAGE_CHARS - 1) + "😀😀" });
    expect(page.text.length).toBeLessThanOrEqual(MAX_PAGE_CHARS);
    expect(page.text).not.toMatch(/[\ud800-\udbff]$/);
    expect(page.truncated).toBe(true);
  });

  it("形の違う値（文字列でない本文・真偽値でない truncated）は、安全な値にする", () => {
    const page = sanitizePage({ title: 1, url: null, text: { length: 99999 }, truncated: "yes" } as unknown as typeof base);
    expect(page).toEqual({ title: "", url: "", text: "", truncated: false });
  });
});

describe("sanitizeUrl", () => {
  it("ユーザー名・パスワード・フラグメントを除く", () => {
    expect(sanitizeUrl("https://user:pass@example.com/a?x=1#access_token=SECRET")).toBe("https://example.com/a?x=1");
    expect(sanitizeUrl("http://token@example.com/")).toBe("http://example.com/");
  });

  it("ふつうの URL は、そのまま（クエリは残す）", () => {
    expect(sanitizeUrl("https://example.com/path/to?q=1&r=2")).toBe("https://example.com/path/to?q=1&r=2");
  });

  it("http・https 以外・解釈できない値・文字列でない値は、空にする（送らない）", () => {
    for (const value of ["javascript:alert(1)", "data:text/html,x", "file:///a", "chrome://version", "", "not a url", "//example.com/"]) {
      expect([value, sanitizeUrl(value)]).toEqual([value, ""]);
    }
    expect(sanitizeUrl(undefined)).toBe("");
    expect(sanitizeUrl(42)).toBe("");
    expect(sanitizeUrl({ href: "https://example.com/" })).toBe("");
  });

  it("長すぎる URL は、まずクエリを落とし、それでも長ければ切る（上限を超えない）", () => {
    const longQuery = `https://example.com/a?${"q=1&".repeat(1_000)}`;
    expect(sanitizeUrl(longQuery)).toBe("https://example.com/a");

    const longPath = `https://example.com/${"p/".repeat(3_000)}`;
    const clipped = sanitizeUrl(longPath);
    expect(clipped.length).toBeLessThanOrEqual(MAX_PAGE_URL_CHARS);
    expect(clipped.endsWith("…")).toBe(true);
  });
});

describe("sanitizeTitle", () => {
  it("空白・改行をそろえて、前後を除く（行を偽造させない）", () => {
    expect(sanitizeTitle("  題\n\n  名\t前 ")).toBe("題 名 前");
  });

  it("長すぎるタイトルは切る。サロゲートペアを途中で切らない", () => {
    const clipped = sanitizeTitle("あ".repeat(10_000));
    expect(clipped.length).toBe(MAX_PAGE_TITLE_CHARS);
    expect(clipped.endsWith("…")).toBe(true);

    // 切る位置に、サロゲートペアがかかる並び
    const emoji = sanitizeTitle("😀".repeat(MAX_PAGE_TITLE_CHARS));
    expect(emoji.length).toBeLessThanOrEqual(MAX_PAGE_TITLE_CHARS);
    expect(emoji).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/); // 孤立した上位サロゲートを残さない
  });

  it("文字列でない値は、空", () => {
    expect(sanitizeTitle(undefined)).toBe("");
    expect(sanitizeTitle(123)).toBe("");
  });
});
