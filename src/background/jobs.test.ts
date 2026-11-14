import { describe, expect, it } from "vitest";
import { isSupportedUrl } from "./jobs";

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
    "https://chrome.google.com/webstore/detail/x",
    "",
    undefined,
  ])("%s は対象外", (url) => {
    expect(isSupportedUrl(url)).toBe(false);
  });
});
