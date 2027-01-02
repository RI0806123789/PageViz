// フォーカスの見張り（focusTrap.ts。#314）。オーバーレイへの組み込みと、元の要素への戻しは overlay.test.ts が確かめる。
// jsdom は、iframe への移動で focusin を出さないので、取り合いの確かめでは、図解の代わりにボタンを渡す。
import { afterEach, describe, expect, it, vi } from "vitest";
import { keepFocusInOverlay, restoreFocus } from "./focusTrap";

function setup() {
  const host = document.createElement("div");
  const shadow = host.attachShadow({ mode: "closed" });
  const frame = document.createElement("button");
  const edge = document.createElement("button");
  const closeButton = document.createElement("button");
  shadow.append(edge, frame, closeButton);
  const link = document.createElement("a");
  link.href = "#x";
  const other = document.createElement("a");
  other.href = "#y";
  document.body.append(link, other, host);
  const abort = new AbortController();
  return { host, shadow, frame: frame as unknown as HTMLIFrameElement, edge, closeButton, link, other, abort };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("keepFocusInOverlay", () => {
  it("ページもフォーカスを囲い込んでいても、取り合いを繰り返さない", () => {
    const { host, frame, edge, closeButton, link, other, abort } = setup();
    keepFocusInOverlay({ host, frame, edge, closeButton, signal: abort.signal, isActive: () => true });
    const takeBack = vi.fn((event: Event) => {
      if (event.target !== other) other.focus();
    });
    document.addEventListener("focusin", takeBack, { signal: abort.signal });

    link.focus();

    expect(document.activeElement).toBe(other);
    expect(takeBack.mock.calls.length).toBeLessThan(5);
    abort.abort();
  });

  it("表示中でなくなった後・見張りを終えた後は、ページのフォーカスに触れない", () => {
    const { host, frame, edge, closeButton, link, other, abort } = setup();
    let active = true;
    keepFocusInOverlay({ host, frame, edge, closeButton, signal: abort.signal, isActive: () => active });
    active = false;
    link.focus();
    expect(document.activeElement).toBe(link);

    active = true;
    abort.abort();
    other.focus();
    expect(document.activeElement).toBe(other);
  });
});

describe("restoreFocus", () => {
  it("取り除かれた要素には戻さない", () => {
    const { link } = setup();
    link.remove();

    restoreFocus(document, link);

    expect(document.activeElement).toBe(document.body);
  });

  it("open の Shadow DOM の中の要素にも、戻せる", () => {
    const owner = document.createElement("div");
    const shadow = owner.attachShadow({ mode: "open" });
    const inner = document.createElement("button");
    shadow.append(inner);
    document.body.append(owner);

    restoreFocus(document, inner);

    expect(shadow.activeElement).toBe(inner);
  });
});
