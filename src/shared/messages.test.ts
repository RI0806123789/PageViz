import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acceptViewerInit,
  ERROR_CODES,
  LOADING_STAGES,
  VIEWER_INIT,
  VIEWER_OPEN_LINK,
  VIEWER_PLAY,
  VIEWER_READY,
  VIEWER_RENDER,
  VIEWER_STREAM_CHUNK,
  VIEWER_STREAM_END,
  VIEWER_STREAM_START,
  isErrorCode,
  isExtractResponse,
  isLoadingStage,
  idleState,
  isViewerReady,
  loadingState,
  MAX_STREAM_ID_CHARS,
  parseJobState,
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

  it("段階の開始時刻を渡すと、時計を読まない（#120: サービスワーカーは deps.now を渡す）", () => {
    const spy = vi.spyOn(Date, "now");
    expect(loadingState("extract", 1_000, 2_000)).toEqual({ status: "loading", stage: "extract", startedAt: 1_000, stageStartedAt: 2_000 });
    expect(loadingState("prepare", undefined, 3_000)).toEqual({ status: "loading", stage: "prepare", startedAt: 3_000, stageStartedAt: 3_000 });
    expect(spy).not.toHaveBeenCalled();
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

  it("追記・終了・描画の合図を解釈する。打ち切りの情報（truncated）は、viewer には渡さない", () => {
    expect(parseViewerMessage({ type: VIEWER_STREAM_CHUNK, html: "x" })).toEqual({ type: VIEWER_STREAM_CHUNK, html: "x" });
    expect(parseViewerMessage({ type: VIEWER_STREAM_END, html: "x" })).toEqual({ type: VIEWER_STREAM_END, html: "x" });
    // 付いていても、取り込まない（打ち切りの通知は、生成物の文書の外に出す）
    expect(parseViewerMessage({ type: VIEWER_STREAM_END, html: "x", truncated: true })).toEqual({
      type: VIEWER_STREAM_END,
      html: "x",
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

  it("継承した値やメッセージの種類に不要なフィールドを読まない", () => {
    const proto = {};
    const unexpected = () => { throw new Error("unexpected read"); };
    for (const name of ["type", "token", "html", "url", "animate"]) {
      Object.defineProperty(proto, name, { get: unexpected });
    }
    const data = Object.create(proto) as Record<string, unknown>;
    expect(isViewerReady(data)).toBe(false);
    expect(parseViewerInit(data)).toBeNull();
    expect(parseViewerOpenLink(data)).toBeNull();
    expect(parseViewerMessage(data)).toBeNull();
    Object.defineProperty(data, "type", { value: VIEWER_PLAY, configurable: true });
    expect(parseViewerMessage(data)).toEqual({ type: VIEWER_PLAY });
    Object.defineProperty(data, "type", { value: VIEWER_STREAM_END });
    Object.defineProperty(data, "html", { value: "" });
    Object.defineProperty(data, "animate", { get: unexpected });
    expect(parseViewerMessage(data)).toEqual({ type: VIEWER_STREAM_END, html: "" });
  });

  it("viewer → 親の準備完了だけを、isViewerReady が見分ける", () => {
    expect(isViewerReady({ type: VIEWER_READY })).toBe(true);
    expect(isViewerReady({ type: VIEWER_PLAY })).toBe(false);
    expect(isViewerReady(null)).toBe(false);
    expect(isViewerReady("PAGEVIZ_VIEWER_READY")).toBe(false);
  });
});

describe("配列は、メッセージとして受け付けない（isRecord に揃えた。#96）", () => {
  // 以前は typeof === "object" だけを見ていたので、type などのプロパティを持つ配列も、通っていた
  const asArray = <T extends object>(props: T): unknown => Object.assign([], props);

  it("parseViewerMessage・isViewerReady・parseViewerInit・parseViewerOpenLink は、配列を null（false）にする", () => {
    expect(parseViewerMessage(asArray({ type: VIEWER_PLAY }))).toBeNull();
    expect(parseViewerMessage(asArray({ type: VIEWER_RENDER, html: "<p>a</p>", animate: true }))).toBeNull();
    expect(isViewerReady(asArray({ type: VIEWER_READY }))).toBe(false);
    expect(parseViewerInit(asArray({ type: VIEWER_INIT, token: "0123456789abcdef0123456789abcdef" }))).toBeNull();
    expect(parseViewerOpenLink(asArray({ type: VIEWER_OPEN_LINK, url: "https://example.com/" }))).toBeNull();
  });
});

describe("idleState（待機の状態の唯一の作り方。#96）", () => {
  it("待機の状態は、呼ぶたびに新しい値（受け取った側が変更しても、ほかに影響しない）", () => {
    const first = idleState();
    expect(first).toEqual({ status: "idle" });
    expect(idleState()).not.toBe(first);
  });

  it("parseJobState も、同じ形の待機の状態を返す（余計なプロパティは捨てる）", () => {
    expect(parseJobState({ status: "idle", extra: 1 })).toEqual(idleState());
  });
});

describe("acceptViewerInit（接続の合図の確かめ。殻と viewer で共通。#97）", () => {
  const token = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const parent = {};
  const channel = () => new MessageChannel();
  const init = (data: unknown, source: unknown, ports: MessagePort[]) =>
    new MessageEvent("message", { data, source: source as MessageEventSource, ports });

  it("親から、トークンが一致し、ポートが添えられていれば、そのポートを返す", () => {
    const { port1 } = channel();
    expect(acceptViewerInit(init({ type: VIEWER_INIT, token }, parent, [port1]), { token, source: parent })).toBe(port1);
  });

  it("送信元が親でない・トークンが違う・ポートがない・期待するトークンが空なら、null", () => {
    const { port1 } = channel();
    expect(acceptViewerInit(init({ type: VIEWER_INIT, token }, {}, [port1]), { token, source: parent })).toBeNull();
    expect(acceptViewerInit(init({ type: VIEWER_INIT, token: `${token}x` }, parent, [port1]), { token, source: parent })).toBeNull();
    expect(acceptViewerInit(init({ type: VIEWER_INIT, token }, parent, []), { token, source: parent })).toBeNull();
    expect(acceptViewerInit(init({ type: VIEWER_INIT, token: "" }, parent, [port1]), { token: "", source: parent })).toBeNull();
    expect(acceptViewerInit(init({ type: "other", token }, parent, [port1]), { token, source: parent })).toBeNull();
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
  it("URL の正規化後にも長さの上限を適用する", () => {
    const url = "https://example.com/" + "あ".repeat(500);
    expect(parseViewerOpenLink({ type: VIEWER_OPEN_LINK, url })).toBeNull();
  });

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

describe("ERROR_CODES・LOADING_STAGES（単一の定義）", () => {
  it("型の元になる一覧に、重複がない", () => {
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
    expect(new Set(LOADING_STAGES).size).toBe(LOADING_STAGES.length);
  });

  it("段階は、進む順", () => {
    expect([...LOADING_STAGES]).toEqual(["prepare", "extract", "generate", "render"]);
  });

  it("isErrorCode・isLoadingStage は、一覧にある値だけを受け付ける", () => {
    for (const code of ERROR_CODES) expect(isErrorCode(code)).toBe(true);
    for (const stage of LOADING_STAGES) expect(isLoadingStage(stage)).toBe(true);
    for (const bad of ["", "unknown", "error", 1, null, undefined, {}]) {
      expect(isErrorCode(bad)).toBe(false);
      expect(isLoadingStage(bad)).toBe(false);
    }
  });
});

describe("parseJobState", () => {
  it("一覧にあるすべてのエラーコード・段階を、受け付ける（一覧と検証が、食い違わない）", () => {
    for (const code of ERROR_CODES) {
      expect(parseJobState({ status: "error", code, message: "m" })).toEqual({ status: "error", code, message: "m" });
    }
    for (const stage of LOADING_STAGES) {
      const state = { status: "loading", stage, startedAt: 1, stageStartedAt: 2 };
      expect(parseJobState(state)).toEqual(state);
    }
  });

  it("done の streamId は、空・長すぎるもの・文字列でないものを捨てる（messageGuard と同じ isStreamId。#121）", () => {
    expect(parseJobState({ status: "done", streamId: "1-abc" })).toEqual({ status: "done", streamId: "1-abc" });
    expect(parseJobState({ status: "done", streamId: "x".repeat(MAX_STREAM_ID_CHARS) })).toEqual({
      status: "done",
      streamId: "x".repeat(MAX_STREAM_ID_CHARS),
    });
    for (const streamId of ["", "x".repeat(MAX_STREAM_ID_CHARS + 1), 1, null]) {
      expect(parseJobState({ status: "done", streamId })).toEqual({ status: "done" });
    }
  });

  it("idle・done を受け付け、余計なプロパティは捨てる", () => {
    expect(parseJobState({ status: "idle", extra: 1 })).toEqual({ status: "idle" });
    expect(parseJobState({ status: "done", extra: 1 })).toEqual({ status: "done" });
  });

  it("形が壊れた値は null", () => {
    for (const bad of [
      null,
      undefined,
      "idle",
      [],
      {},
      { status: "unknown" },
      { status: 1 },
      { status: "loading" },
      { status: "loading", stage: "nope", startedAt: 1, stageStartedAt: 1 },
      { status: "loading", stage: "prepare", startedAt: "1", stageStartedAt: 1 },
      { status: "loading", stage: "prepare", startedAt: 1, stageStartedAt: Number.NaN },
      { status: "loading", stage: "prepare", startedAt: Number.POSITIVE_INFINITY, stageStartedAt: 1 },
      { status: "error", code: "NOPE", message: "m" },
      { status: "error", code: "UNKNOWN" },
      { status: "error", code: "UNKNOWN", message: 1 },
    ]) {
      expect([bad, parseJobState(bad)]).toEqual([bad, null]);
    }
  });
});

describe("完了状態の表示識別子", () => {
  it("ストレージから読み直しても識別子を保持し、余計な値を除く", () => {
    expect(parseJobState({ status: "done", streamId: "current", extra: "ignored" }))
      .toEqual({ status: "done", streamId: "current" });
  });

  it.each([undefined, null, 1, "", {}])("旧版や不正な識別子でも完了状態を読める: %s", (streamId) => {
    expect(parseJobState({ status: "done", streamId })).toEqual({ status: "done" });
  });
});
