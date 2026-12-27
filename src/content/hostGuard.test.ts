// ホスト要素の改変への備え（hostGuard.ts。#46）。MutationObserver は、jsdom でも動く。
// ページに実際に隠されるか・押せなくなるか、は、E2E（e2e/security.mjs の G）が確かめる。
import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type HostGuardOptions, guardHost, restoreHostAttributes } from "./hostGuard";

// MutationObserver の通知は、マイクロタスクで届く
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("restoreHostAttributes", () => {
  const expected = new Map([
    ["id", "pageviz-root"],
    ["style", "position: fixed;"],
  ]);

  function makeHost(): HTMLElement {
    const host = document.createElement("div");
    for (const [name, value] of expected) host.setAttribute(name, value);
    return host;
  }

  it("変わっていなければ、何もしない（false）", () => {
    const host = makeHost();
    expect(restoreHostAttributes(host, expected)).toBe(false);
  });

  it("書き換えられた値を、持つべき値に戻す", () => {
    const host = makeHost();
    host.setAttribute("style", "display: none !important;");
    expect(restoreHostAttributes(host, expected)).toBe(true);
    expect(host.getAttribute("style")).toBe("position: fixed;");
  });

  it("外された属性（id）を、付け直す", () => {
    const host = makeHost();
    host.removeAttribute("id");
    expect(restoreHostAttributes(host, expected)).toBe(true);
    expect(host.id).toBe("pageviz-root");
  });

  it("足された属性（hidden・inert・class など）を、取り除く", () => {
    const host = makeHost();
    host.setAttribute("hidden", "");
    host.setAttribute("inert", "");
    host.setAttribute("popover", "manual");
    host.className = "x";
    expect(restoreHostAttributes(host, expected)).toBe(true);
    expect(host.getAttributeNames().sort()).toEqual(["id", "style"]);
  });
});

describe("guardHost", () => {
  let host: HTMLElement;
  let frame: HTMLIFrameElement;
  let controller: AbortController;
  let active: boolean;
  let onLost: Mock<() => void>;
  let onAttributesRestored: Mock<() => void>;

  function start(overrides: Partial<HostGuardOptions> = {}): void {
    guardHost({
      host,
      frame,
      hostAttributes: new Map(host.getAttributeNames().map((name) => [name, host.getAttribute(name) ?? ""])),
      signal: controller.signal,
      isActive: () => active,
      onLost,
      onAttributesRestored,
      ...overrides,
    });
  }

  beforeEach(() => {
    host = document.createElement("div");
    host.id = "pageviz-root";
    host.setAttribute("style", "position: fixed;");
    frame = document.createElement("iframe");
    host.append(frame);
    document.documentElement.append(host);
    controller = new AbortController();
    active = true;
    onLost = vi.fn();
    onAttributesRestored = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    controller.abort();
    host.remove();
  });

  it("すでに中断済みなら、見張りを始めない（#257）", () => {
    controller.abort();
    const observe = vi.spyOn(MutationObserver.prototype, "observe");
    const listen = vi.spyOn(controller.signal, "addEventListener");
    start();
    expect(observe).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
  });

  it("何も起きなければ、何も呼ばない", async () => {
    start();
    await flush();
    expect(onLost).not.toHaveBeenCalled();
    expect(onAttributesRestored).not.toHaveBeenCalled();
  });

  it("ホストに追加された popover と hidden を取り除き、知らせる（#106）", async () => {
    start();
    host.setAttribute("popover", "manual");
    host.setAttribute("hidden", "");
    await flush();
    expect(host.hasAttribute("popover")).toBe(false);
    expect(host.hasAttribute("hidden")).toBe(false);
    expect(onAttributesRestored).toHaveBeenCalled();
    expect(onLost).not.toHaveBeenCalled();
  });

  it("見張りを始める前に書き換えられていた属性も、始めるときに戻す（MutationObserver は、後からの変化しか知らせない。#106）", () => {
    const hostAttributes = new Map(host.getAttributeNames().map((name) => [name, host.getAttribute(name) ?? ""]));
    host.setAttribute("inert", "");
    start({ hostAttributes });
    expect(host.hasAttribute("inert")).toBe(false);
    expect(onAttributesRestored).toHaveBeenCalledTimes(1);
  });

  it.each(["同じ親", "新しいルート"])("初回読み込み前に%sへ付け直されたら終了する", async (target) => {
    const root = document.documentElement;
    start();
    try {
      if (target === "新しいルート") root.replaceWith(document.createElement("html"));
      document.documentElement.append(host);
      await flush();
      expect(onLost).toHaveBeenCalledTimes(1);
    } finally {
      controller.abort();
      if (root !== document.documentElement) document.documentElement.replaceWith(root);
    }
  });

  it("文書から取り外されたら、結果を失ったと知らせる", async () => {
    start();
    host.remove();
    await flush();
    expect(onLost).toHaveBeenCalledTimes(1);
  });

  it("別の要素へ移されても、結果を失ったと知らせる（親が <html> でなくなる）", async () => {
    start();
    const other = document.createElement("div");
    document.body.append(other);
    other.append(host);
    await flush();
    expect(onLost).toHaveBeenCalled();
    other.remove();
  });

  it("同じ場所への付け直しで iframe が読み込み直されたら（2 回目の load）、結果を失ったと知らせる", () => {
    start();
    frame.dispatchEvent(new Event("load")); // 最初の読み込み（殻）は、失われたのではない
    expect(onLost).not.toHaveBeenCalled();
    frame.dispatchEvent(new Event("load"));
    expect(onLost).toHaveBeenCalledTimes(1);
  });

  it("見張る状態でなければ（引き戻し中・別の表示に置き換わった）、何も呼ばない", async () => {
    active = false;
    start();
    host.setAttribute("popover", "manual");
    frame.dispatchEvent(new Event("load"));
    frame.dispatchEvent(new Event("load"));
    host.remove();
    await flush();
    expect(onLost).not.toHaveBeenCalled();
    expect(onAttributesRestored).not.toHaveBeenCalled();
  });

  it("見張りが終わった（abort）後は、何も呼ばない", async () => {
    start();
    controller.abort();
    host.remove();
    frame.dispatchEvent(new Event("load"));
    frame.dispatchEvent(new Event("load"));
    await flush();
    expect(onLost).not.toHaveBeenCalled();
  });
});
