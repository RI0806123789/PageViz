import { describe, expect, it } from "vitest";
import {
  type MessageSenderLike,
  isExtensionPageSender,
  isTabId,
  isTopFrameContentSender,
  isTrustedBackgroundSender,
  parseBackgroundRequest,
  parseContentEvent,
  parseContentRequest,
  parseContentResponse,
} from "./messageGuard";

const ID = "abcdefghijklmnopabcdefghijklmnop";
const ORIGIN = `chrome-extension://${ID}/`;

describe("isTabId", () => {
  it("0 以上の整数だけ", () => {
    for (const ok of [0, 1, 42, 2_147_483_647]) expect(isTabId(ok)).toBe(true);
    for (const bad of [-1, 1.5, NaN, Infinity, "1", null, undefined, {}, [], true]) expect(isTabId(bad)).toBe(false);
  });
});

describe("送信元の検証", () => {
  const popup: MessageSenderLike = { id: ID, url: `${ORIGIN}popup.html` };
  // E2E では、popup.html をタブとして開いて送る（sender.tab が付く）。これも、拡張機能のページとして受け付ける。
  const popupAsTab: MessageSenderLike = { id: ID, url: `${ORIGIN}popup.html`, tab: { id: 7 }, frameId: 0 };
  const contentScript: MessageSenderLike = { id: ID, url: "https://example.com/page", tab: { id: 7 }, frameId: 0 };

  it("拡張機能のページ（ポップアップ・設定画面。タブで開いたものを含む）を受け付ける", () => {
    expect(isExtensionPageSender(popup, ID, ORIGIN)).toBe(true);
    expect(isExtensionPageSender(popupAsTab, ID, ORIGIN)).toBe(true);
    expect(isExtensionPageSender({ id: ID, url: `${ORIGIN}options.html` }, ID, ORIGIN)).toBe(true);
  });

  it("コンテンツスクリプト・別の拡張機能・URL のないものは、拡張機能のページとは認めない", () => {
    expect(isExtensionPageSender(contentScript, ID, ORIGIN)).toBe(false);
    expect(isExtensionPageSender({ id: "otherextensionidotherextensionid", url: `${ORIGIN}popup.html` }, ID, ORIGIN)).toBe(false);
    expect(isExtensionPageSender({ id: ID }, ID, ORIGIN)).toBe(false);
    // オリジンの前方一致の抜け: 別の拡張機能 ID が、この ID で始まっていても、通さない（末尾の / まで含めて比べる）
    expect(isExtensionPageSender({ id: ID, url: `chrome-extension://${ID}evil/popup.html` }, ID, ORIGIN)).toBe(false);
  });

  it("コンテンツスクリプトが最上位のフレームから送ったときだけ、通知として受け付ける", () => {
    expect(isTopFrameContentSender(contentScript, ID, ORIGIN)).toBe(true);
    expect(isTopFrameContentSender({ ...contentScript, frameId: 3 }, ID, ORIGIN)).toBe(false); // 子フレーム
    expect(isTopFrameContentSender({ ...contentScript, tab: undefined }, ID, ORIGIN)).toBe(false); // タブがない
    expect(isTopFrameContentSender({ ...contentScript, tab: { id: -1 } }, ID, ORIGIN)).toBe(false);
    expect(isTopFrameContentSender({ ...contentScript, id: "otherextensionidotherextensionid" }, ID, ORIGIN)).toBe(false);
  });

  it("拡張機能のページ（タブで開いた popup.html）が、コンテンツスクリプトのふりをした通知は、受け付けない", () => {
    expect(isTopFrameContentSender(popupAsTab, ID, ORIGIN)).toBe(false);
  });

  it("コンテンツスクリプトは、タブに属さない自分の拡張機能の文脈（サービスワーカー）からだけ、依頼を受ける", () => {
    expect(isTrustedBackgroundSender({ id: ID, url: `${ORIGIN}background.js` }, ID)).toBe(true);
    expect(isTrustedBackgroundSender({ id: ID, tab: { id: 1 } }, ID)).toBe(false);
    expect(isTrustedBackgroundSender({ id: "otherextensionidotherextensionid" }, ID)).toBe(false);
    expect(isTrustedBackgroundSender({}, ID)).toBe(false);
  });
});

describe("parseBackgroundRequest", () => {
  it.each(["START", "RESTORE", "CANCEL", "GET_STATE"])("%s は、tabId が 0 以上の整数のとき、受け付ける", (type) => {
    expect(parseBackgroundRequest({ type, tabId: 12 })).toEqual({ type, tabId: 12 });
    expect(parseBackgroundRequest({ type, tabId: 0 })).toEqual({ type, tabId: 0 });
  });

  it("余計なフィールドは捨て、必要な 2 つだけを返す", () => {
    expect(parseBackgroundRequest({ type: "START", tabId: 1, extra: "x", __proto__: { evil: 1 } })).toEqual({ type: "START", tabId: 1 });
  });

  it("null・配列・文字列・tabId の不正（未指定・負・小数・文字列・NaN）・知らない type は、null", () => {
    for (const bad of [
      null,
      undefined,
      "START",
      42,
      [],
      {},
      { type: "START" },
      { type: "START", tabId: -1 },
      { type: "START", tabId: 1.5 },
      { type: "START", tabId: "1" },
      { type: "START", tabId: NaN },
      { type: "START", tabId: null },
      { type: "OVERLAY_CLOSED", tabId: 1 },
      { type: "start", tabId: 1 },
      { type: ["START"], tabId: 1 },
    ]) {
      expect([bad, parseBackgroundRequest(bad)]).toEqual([bad, null]);
    }
  });
});

describe("parseContentEvent", () => {
  it("OVERLAY_CLOSED を、streamId あり・なしで受け付ける", () => {
    expect(parseContentEvent({ type: "OVERLAY_CLOSED" })).toEqual({ type: "OVERLAY_CLOSED" });
    expect(parseContentEvent({ type: "OVERLAY_CLOSED", streamId: "1-abc-def" })).toEqual({ type: "OVERLAY_CLOSED", streamId: "1-abc-def" });
  });

  it("streamId が文字列でない・空・異常に長いもの、ほかの type は、null", () => {
    for (const bad of [
      null,
      "OVERLAY_CLOSED",
      { type: "START", tabId: 1 },
      { type: "OVERLAY_CLOSED", streamId: 5 },
      { type: "OVERLAY_CLOSED", streamId: "" },
      { type: "OVERLAY_CLOSED", streamId: "x".repeat(201) },
      { type: "OVERLAY_CLOSED", streamId: null },
    ]) {
      expect([bad, parseContentEvent(bad)]).toEqual([bad, null]);
    }
  });
});

describe("parseContentRequest", () => {
  it("正しい形の依頼を、すべて受け付ける", () => {
    expect(parseContentRequest({ type: "EXTRACT" })).toEqual({ type: "EXTRACT" });
    expect(parseContentRequest({ type: "PING" })).toEqual({ type: "PING" });
    expect(parseContentRequest({ type: "RENDER", html: "<p>a</p>" })).toEqual({ type: "RENDER", html: "<p>a</p>" });
    expect(parseContentRequest({ type: "RENDER", html: "<p>a</p>", streamId: "s1" })).toEqual({ type: "RENDER", html: "<p>a</p>", streamId: "s1" });
    expect(parseContentRequest({ type: "RENDER_START", html: "<a>", streamId: "s1" })).toEqual({ type: "RENDER_START", html: "<a>", streamId: "s1" });
    expect(parseContentRequest({ type: "RENDER_CHUNK", html: "<b>", streamId: "s1" })).toEqual({ type: "RENDER_CHUNK", html: "<b>", streamId: "s1" });
    expect(parseContentRequest({ type: "RENDER_END", html: "", streamId: "s1", truncated: false })).toEqual({ type: "RENDER_END", html: "", streamId: "s1", truncated: false });
    expect(parseContentRequest({ type: "RESTORE" })).toEqual({ type: "RESTORE" });
    expect(parseContentRequest({ type: "RESTORE", streamId: "s1", immediate: true })).toEqual({ type: "RESTORE", streamId: "s1", immediate: true });
  });

  it("html が文字列でない・streamId の欠落・truncated が真偽値でないものは、null", () => {
    for (const bad of [
      null,
      "EXTRACT",
      [],
      {},
      { type: "RENDER" },
      { type: "RENDER", html: 1 },
      { type: "RENDER", html: "x", streamId: 3 },
      { type: "RENDER_START", html: "x" },
      { type: "RENDER_CHUNK", streamId: "s1" },
      { type: "RENDER_END", html: "x", streamId: "s1" },
      { type: "RENDER_END", html: "x", streamId: "s1", truncated: "yes" },
      { type: "RESTORE", streamId: 5 },
      { type: "RESTORE", immediate: "true" },
      { type: "UNKNOWN" },
    ]) {
      expect([bad, parseContentRequest(bad)]).toEqual([bad, null]);
    }
  });
});

describe("parseContentResponse", () => {
  it("長いエラー文は 500 文字に収め、サロゲートペアを分断しない", () => {
    const failure = (message: string) => parseContentResponse({ ok: false, message });
    expect(failure("a".repeat(100_000))).toEqual({ ok: false, message: "a".repeat(500) });
    const prefix = "a".repeat(499);
    expect(failure(prefix + "𠮷")).toEqual({ ok: false, message: prefix });
  });

  const page = { title: "題", url: "https://example.com/", text: "本文", truncated: false };

  it("抽出の成功・表示の成功・失敗を、正しい形で受け付ける", () => {
    expect(parseContentResponse({ ok: true, page })).toEqual({ ok: true, page });
    expect(parseContentResponse({ ok: true })).toEqual({ ok: true });
    expect(parseContentResponse({ ok: true, closed: true })).toEqual({ ok: true, closed: true });
    expect(parseContentResponse({ ok: true, closed: false })).toEqual({ ok: true, closed: false });
    expect(parseContentResponse({ ok: false, message: "失敗" })).toEqual({ ok: false, message: "失敗" });
  });

  it("余計なプロパティは捨てる", () => {
    expect(parseContentResponse({ ok: true, page: { ...page, extra: 1 }, extra: 2 })).toEqual({ ok: true, page });
    expect(parseContentResponse({ ok: false, message: "m", extra: 1 })).toEqual({ ok: false, message: "m" });
  });

  it("形が壊れた応答は null", () => {
    for (const bad of [
      null,
      undefined,
      "ok",
      [],
      {},
      { ok: "true" },
      { ok: 1 },
      { ok: false },
      { ok: false, message: 1 },
      { ok: true, page: null },
      { ok: true, page: "x" },
      { ok: true, page: undefined },
      { ok: true, page: { ...page, title: 1 } },
      { ok: true, page: { ...page, truncated: "no" } },
      { ok: true, page: { title: "題" } },
      { ok: true, closed: "yes" },
    ]) {
      expect([bad, parseContentResponse(bad)]).toEqual([bad, null]);
    }
  });
});
