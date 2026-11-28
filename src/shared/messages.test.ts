import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  VIEWER_INIT,
  VIEWER_OPEN_LINK,
  VIEWER_PLAY,
  VIEWER_READY,
  VIEWER_RENDER,
  VIEWER_STREAM_CHUNK,
  VIEWER_STREAM_END,
  VIEWER_STREAM_START,
  isExtractResponse,
  isViewerReady,
  loadingState,
  parseViewerInit,
  parseViewerMessage,
  parseViewerOpenLink,
} from "./messages";

describe("loadingState", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("最初の段階は、全体の開始と段階の開始が、同じ時刻になる（時刻を 1 回だけ読む）", () => {
    vi.setSystemTime(1_000);
    const spy = vi.spyOn(Date, "now");
    const state = loadingState("prepare");
    expect(state).toEqual({ status: "loading", stage: "prepare", startedAt: 1_000, stageStartedAt: 1_000 });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("段階が進むときは、全体の開始時刻を引き継ぎ、段階の開始だけが新しくなる", () => {
    vi.setSystemTime(5_000);
    expect(loadingState("generate", 1_000)).toEqual({
      status: "loading",
      stage: "generate",
      startedAt: 1_000,
      stageStartedAt: 5_000,
    });
  });
});

describe("parseViewerMessage（viewer が受け付けるメッセージ）", () => {
  it("一括の表示・逐次の開始は、html と animate（true のときだけ true）を持つ", () => {
    expect(parseViewerMessage({ type: VIEWER_RENDER, html: "<p>a</p>", animate: true })).toEqual({
      type: VIEWER_RENDER,
      html: "<p>a</p>",
      animate: true,
    });
    expect(parseViewerMessage({ type: VIEWER_STREAM_START, html: "<p>a</p>", animate: "yes" })).toEqual({
      type: VIEWER_STREAM_START,
      html: "<p>a</p>",
      animate: false,
    });
    expect(parseViewerMessage({ type: VIEWER_RENDER, html: "" })).toEqual({
      type: VIEWER_RENDER,
      html: "",
      animate: false,
    });
  });

  it("追記・終了・描画の合図を解釈する。truncated は true のときだけ true", () => {
    expect(parseViewerMessage({ type: VIEWER_STREAM_CHUNK, html: "x" })).toEqual({ type: VIEWER_STREAM_CHUNK, html: "x" });
    expect(parseViewerMessage({ type: VIEWER_STREAM_END, html: "x", truncated: true })).toEqual({
      type: VIEWER_STREAM_END,
      html: "x",
      truncated: true,
    });
    expect(parseViewerMessage({ type: VIEWER_STREAM_END, html: "x", truncated: 1 })).toEqual({
      type: VIEWER_STREAM_END,
      html: "x",
      truncated: false,
    });
    expect(parseViewerMessage({ type: VIEWER_PLAY })).toEqual({ type: VIEWER_PLAY });
  });

  it("html が文字列でない・知らない type・オブジェクトでない値は、null（無視する）", () => {
    expect(parseViewerMessage({ type: VIEWER_RENDER, html: 123 })).toBeNull();
    expect(parseViewerMessage({ type: VIEWER_STREAM_CHUNK })).toBeNull();
    expect(parseViewerMessage({ type: VIEWER_STREAM_END, html: null })).toBeNull();
    expect(parseViewerMessage({ type: "OTHER", html: "x" })).toBeNull();
    expect(parseViewerMessage(null)).toBeNull();
    expect(parseViewerMessage("PAGEVIZ_VIEWER_PLAY")).toBeNull();
    expect(parseViewerMessage(undefined)).toBeNull();
  });

  it("viewer → 親の準備完了だけを、isViewerReady が見分ける", () => {
    expect(isViewerReady({ type: VIEWER_READY })).toBe(true);
    expect(isViewerReady({ type: VIEWER_PLAY })).toBe(false);
    expect(isViewerReady(null)).toBe(false);
    expect(isViewerReady("PAGEVIZ_VIEWER_READY")).toBe(false);
  });
});

describe("parseViewerInit（接続の合図）", () => {
  const token = "0f8fad5b-d9cb-469f-a165-70867728950e";

  it("type と、適切な長さのトークンだけを受け付ける", () => {
    expect(parseViewerInit({ type: VIEWER_INIT, token })).toEqual({ type: VIEWER_INIT, token });
  });

  it("トークンが、短すぎる・長すぎる・文字列でない、type が違う、は null（推測しやすい短いトークンを通さない）", () => {
    for (const bad of [
      null,
      "PAGEVIZ_VIEWER_INIT",
      { type: VIEWER_INIT },
      { type: VIEWER_INIT, token: "" },
      { type: VIEWER_INIT, token: "short" },
      { type: VIEWER_INIT, token: "x".repeat(129) },
      { type: VIEWER_INIT, token: 1234567890123456 },
      { type: VIEWER_READY, token },
    ]) {
      expect([bad, parseViewerInit(bad)]).toEqual([bad, null]);
    }
  });
});

describe("parseViewerOpenLink（利用者が押したリンク）", () => {
  it("http・https の絶対 URL だけを、正規化して受け付ける", () => {
    expect(parseViewerOpenLink({ type: VIEWER_OPEN_LINK, url: "https://example.com/a?b=1#c" })).toEqual({
      type: VIEWER_OPEN_LINK,
      url: "https://example.com/a?b=1#c",
    });
    expect(parseViewerOpenLink({ type: VIEWER_OPEN_LINK, url: "http://localhost:3000" })?.url).toBe("http://localhost:3000/");
  });

  it("javascript:・data:・file:・chrome-extension:・blob:・相対 URL・空・長すぎるもの・型の違うものは、null", () => {
    for (const url of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "data:text/html,<script>1</script>",
      "file:///C:/secret.txt",
      "chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html",
      "blob:https://example.com/uuid",
      "/relative/path",
      "relative.html",
      "//example.com/protocol-relative",
      "",
      `https://example.com/${"a".repeat(2048)}`,
    ]) {
      expect([url, parseViewerOpenLink({ type: VIEWER_OPEN_LINK, url })]).toEqual([url, null]);
    }
    expect(parseViewerOpenLink({ type: VIEWER_OPEN_LINK, url: 123 })).toBeNull();
    expect(parseViewerOpenLink({ type: "OTHER", url: "https://example.com/" })).toBeNull();
    expect(parseViewerOpenLink(null)).toBeNull();
  });
});

describe("isExtractResponse", () => {
  it("本文つきの成功だけを、抽出の応答とみなす", () => {
    const page = { title: "t", url: "https://example.com/", text: "本文", truncated: false };
    expect(isExtractResponse({ ok: true, page })).toBe(true);
    expect(isExtractResponse({ ok: true })).toBe(false);
    expect(isExtractResponse({ ok: true, closed: false })).toBe(false);
    expect(isExtractResponse({ ok: false, message: "失敗" })).toBe(false);
  });

  it("page が不正な値（null・文字列）でも、抽出の応答とはみなさない", () => {
    const broken = JSON.parse('{"ok":true,"page":null}') as Parameters<typeof isExtractResponse>[0];
    expect(isExtractResponse(broken)).toBe(false);
    const text = JSON.parse('{"ok":true,"page":"x"}') as Parameters<typeof isExtractResponse>[0];
    expect(isExtractResponse(text)).toBe(false);
  });
});
