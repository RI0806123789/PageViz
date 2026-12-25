import { describe, expect, it } from "vitest";
import { MAX_PAGE_CHARS, MAX_PAGE_TITLE_CHARS, MAX_PAGE_URL_CHARS } from "./constants";
import { isSupportedUrl, sanitizePage, sanitizeTitle, sanitizeUrlForPrompt } from "./pageMeta";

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
    "https://chromewebstore.google.com:8080/",
    "https://chromewebstore.google.com./",
    "https://user:pass@" + "chrome.google.com:444//WEBSTORE/item",
    "https://bad host/",
    "https://",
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

  it("短い URL でも、クエリ内の認証情報を送信用の抽出結果から除く", () => {
    const page = sanitizePage({ ...base, url: "https://example.com/a?access_token=dummy-token&code=dummy-code" });
    expect(page).toEqual(base);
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

describe("sanitizeUrlForPrompt", () => {
  it("ユーザー名・パスワード・クエリ・フラグメントを除く", () => {
    expect(sanitizeUrlForPrompt("https://user:pass@example.com/a?x=1#access_token=SECRET")).toBe("https://example.com/a");
    expect(sanitizeUrlForPrompt("http://token@example.com/")).toBe("http://example.com/");
  });

  it("クエリのない URL は、パスを保つ（エンコードされた ? と # もパスの一部）", () => {
    expect(sanitizeUrlForPrompt("https://example.com/path/to")).toBe("https://example.com/path/to");
    expect(sanitizeUrlForPrompt("https://example.com/path%3Fto%23section")).toBe("https://example.com/path%3Fto%23section");
  });

  it.each([
    "access_token=dummy-token&code=dummy-code",
    "ACCESS_TOKEN=dummy-token&%63ode=dummy-code",
    "code=first-dummy&code=second-dummy",
    "custom_credential=unknown-dummy",
    "q=ordinary-query&page=2",
    "",
  ])("名前・表記・長さにかかわらず、クエリ全体を除く: %s", (query) => {
    expect(sanitizeUrlForPrompt(`https://example.com/article?${query}`)).toBe("https://example.com/article");
  });

  it("http・https 以外・解釈できない値・文字列でない値は、空にする（送らない）", () => {
    for (const value of ["javascript:alert(1)", "data:text/html,x", "file:///a", "chrome://version", "", "not a url", "//example.com/"]) {
      expect([value, sanitizeUrlForPrompt(value)]).toEqual([value, ""]);
    }
    expect(sanitizeUrlForPrompt(undefined)).toBe("");
    expect(sanitizeUrlForPrompt(42)).toBe("");
    expect(sanitizeUrlForPrompt({ href: "https://example.com/" })).toBe("");
  });

  it("クエリを除いても長すぎる URL は、切る（上限を超えない）", () => {
    const longQuery = `https://example.com/a?${"q=1&".repeat(1_000)}`;
    expect(sanitizeUrlForPrompt(longQuery)).toBe("https://example.com/a");

    const longPath = `https://example.com/${"p/".repeat(3_000)}`;
    const clipped = sanitizeUrlForPrompt(longPath);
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
