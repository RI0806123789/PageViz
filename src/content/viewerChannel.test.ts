// viewer との接続（viewerChannel.ts）。トークンの発行・MessageChannel での接続・リンクの扱いを確かめる。
// 実際の殻・viewer との接続（別プロセスの iframe）は、E2E（e2e/security.mjs の A・F）が確かめる。
import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VIEWER_INIT, VIEWER_OPEN_LINK, VIEWER_PLAY, VIEWER_READY } from "../shared/messages";
import {
  VIEWER_READY_TIMEOUT_MS,
  connectViewer,
  createToken,
  openLinkFromViewer,
  postToViewer,
} from "./viewerChannel";

describe("createToken", () => {
  it("16 バイトの乱数を 16 進数にした、32 文字（viewer が受け付ける長さ）", () => {
    expect(createToken()).toMatch(/^[0-9a-f]{32}$/);
  });

  it("呼ぶたびに違う値", () => {
    const tokens = new Set(Array.from({ length: 50 }, () => createToken()));
    expect(tokens.size).toBe(50);
  });
});

describe("openLinkFromViewer", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("利用者の操作（ユーザーアクティベーション）がなければ、開かない", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    vi.stubGlobal("navigator", { userActivation: { isActive: false } });
    openLinkFromViewer("https://example.com/");
    expect(open).not.toHaveBeenCalled();
  });

  it("ユーザーアクティベーションが取れない環境でも、開かない", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    vi.stubGlobal("navigator", {});
    openLinkFromViewer("https://example.com/");
    expect(open).not.toHaveBeenCalled();
  });

  it("操作の直後なら、noopener の新しいタブで開く（開いた先から、このページを操作させない）", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    vi.stubGlobal("navigator", { userActivation: { isActive: true } });
    openLinkFromViewer("https://example.com/a");
    expect(open).toHaveBeenCalledWith("https://example.com/a", "_blank", "noopener,noreferrer");
  });
});

describe("connectViewer", () => {
  const TOKEN = "0123456789abcdef0123456789abcdef";
  let frame: HTMLIFrameElement;
  let postMessage: ReturnType<typeof vi.fn>;
  let controller: AbortController;
  let openLink: Mock<(url: string) => void>;
  const openPorts: MessagePort[] = [];

  beforeEach(() => {
    frame = document.createElement("iframe");
    postMessage = vi.fn();
    // iframe の中の window（jsdom には、別の window がない）。VIEWER_INIT の届き先の模擬。
    Object.defineProperty(frame, "contentWindow", { value: { postMessage }, configurable: true });
    controller = new AbortController();
    openLink = vi.fn();
  });

  afterEach(() => {
    controller.abort();
    for (const port of openPorts.splice(0)) port.close();
    vi.useRealTimers();
  });

  /** 接続する。ready を待たないテストでも、後片付けの abort が、未処理の拒否にならないようにする。 */
  function connect(): ReturnType<typeof connectViewer> {
    const connection = connectViewer(frame, TOKEN, controller.signal, openLink);
    connection.ready.catch(() => undefined);
    openPorts.push(connection.port);
    return connection;
  }

  /** load の後に viewer へ届いた、ポート（viewer 側）。 */
  function receivedPort(): MessagePort {
    const transfer = (postMessage.mock.calls[0] as [unknown, string, MessagePort[]])[2];
    const port = transfer[0]!;
    openPorts.push(port);
    return port;
  }

  it("iframe の load の後、トークンとポートを、1 回だけ送る（targetOrigin は、不透明な origin のため * になる）", () => {
    connect();
    expect(postMessage).not.toHaveBeenCalled(); // 読み込みの前には、送らない

    frame.dispatchEvent(new Event("load"));
    expect(postMessage).toHaveBeenCalledTimes(1);
    const [message, targetOrigin, transfer] = postMessage.mock.calls[0] as [unknown, string, unknown[]];
    expect(message).toEqual({ type: VIEWER_INIT, token: TOKEN });
    expect(targetOrigin).toBe("*");
    expect(transfer).toHaveLength(1);

    frame.dispatchEvent(new Event("load")); // 読み込み直しでは、もう送らない
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it("viewer がポートの上で VIEWER_READY を返すと、ready が解決する", async () => {
    const { ready } = connect();
    frame.dispatchEvent(new Event("load"));
    receivedPort().postMessage({ type: VIEWER_READY });
    await expect(ready).resolves.toBeUndefined();
  });

  it("VIEWER_READY 以外のメッセージでは、解決しない（トークンを知らない者の合図などを無視する）", async () => {
    vi.useFakeTimers();
    const { ready } = connect();
    const settled = vi.fn();
    void ready.then(settled, () => undefined);
    frame.dispatchEvent(new Event("load"));
    receivedPort().postMessage({ type: VIEWER_PLAY });
    await vi.advanceTimersByTimeAsync(VIEWER_READY_TIMEOUT_MS - 1);
    expect(settled).not.toHaveBeenCalled();
  });

  it("準備完了の後は、リンクの通知だけを受け、http・https の絶対 URL だけを開く", async () => {
    const { ready } = connect();
    frame.dispatchEvent(new Event("load"));
    const viewerSide = receivedPort();
    viewerSide.postMessage({ type: VIEWER_READY });
    await ready;

    viewerSide.postMessage({ type: VIEWER_OPEN_LINK, url: "javascript:alert(1)" });
    viewerSide.postMessage({ type: VIEWER_OPEN_LINK, url: "/relative" });
    viewerSide.postMessage({ type: VIEWER_PLAY });
    viewerSide.postMessage({ type: VIEWER_OPEN_LINK, url: "https://example.com/x" });
    await vi.waitFor(() => expect(openLink).toHaveBeenCalledTimes(1));
    expect(openLink).toHaveBeenCalledWith("https://example.com/x");
  });

  it.each(["事前中断", "中断", "タイムアウト"])("load 前の%sで未転送のポートを閉じる", async (cause) => {
    vi.useFakeTimers();
    const channel = new MessageChannel();
    const close = vi.spyOn(channel.port2, "close");
    vi.stubGlobal("MessageChannel", class {
      port1 = channel.port1;
      port2 = channel.port2;
    });
    try {
      if (cause === "事前中断") controller.abort();
      const { ready, port } = connect();
      if (cause === "中断") controller.abort();
      await vi.advanceTimersByTimeAsync(VIEWER_READY_TIMEOUT_MS);
      await expect(ready).rejects.toThrow(/中断|タイムアウト/);
      expect(close).toHaveBeenCalledTimes(1);
      expect(port.onmessage).toBeNull();
      frame.dispatchEvent(new Event("load"));
      expect(postMessage).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("転送後に中断しても相手に渡したポートは閉じない", async () => {
    const { ready, port } = connect();
    frame.dispatchEvent(new Event("load"));
    const close = vi.spyOn(receivedPort(), "close");
    controller.abort();
    await expect(ready).rejects.toThrow(/中断/);
    expect(close).not.toHaveBeenCalled();
    expect(port.onmessage).toBeNull();
  });

  it("上限の時間（5 秒）までに準備完了が返らなければ、タイムアウトで拒否する", async () => {
    vi.useFakeTimers();
    const { ready } = connect();
    const rejection = expect(ready).rejects.toThrow(/タイムアウト/);
    await vi.advanceTimersByTimeAsync(VIEWER_READY_TIMEOUT_MS);
    await rejection;
  });

  it("中断（abort）されたら、拒否する。その後の load では、何も送らない", async () => {
    const { ready } = connect();
    const rejection = expect(ready).rejects.toThrow(/中断/);
    controller.abort();
    await rejection;
    frame.dispatchEvent(new Event("load"));
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("最初から中断されていれば、すぐ拒否する", async () => {
    controller.abort();
    const { ready } = connect();
    await expect(ready).rejects.toThrow(/中断/);
  });
});

describe("postToViewer", () => {
  it("ポートの上で、メッセージをそのまま送る（ホストページの window には、何も出ない）", async () => {
    const channel = new MessageChannel();
    const received = new Promise<unknown>((resolve) => {
      channel.port2.onmessage = (event: MessageEvent) => resolve(event.data);
    });
    postToViewer(channel.port1, { type: VIEWER_PLAY });
    await expect(received).resolves.toEqual({ type: VIEWER_PLAY });
    channel.port1.close();
    channel.port2.close();
  });
});
