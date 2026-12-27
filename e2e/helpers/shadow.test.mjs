// e2e/helpers/shadow.mjs の waitOverlayRevealed（計測が、塗り替えの終わりを待つ。#268）。CDP は、偽物に差し替える。
import { describe, expect, it, vi } from "vitest";
import { waitOverlayRevealed } from "./shadow.mjs";

const element = (nodeId, attributes, rest = {}) => ({ nodeId, nodeType: 1, attributes, ...rest });
const frameStyle = (style) => ["class", "frame", "style", style];
/** オーバーレイの中に .frame がある、ページ全体の木（frame が null なら、オーバーレイがない）。 */
const documentWith = (frame) => ({
  root: {
    nodeId: 1,
    nodeType: 9,
    children: frame ? [element(2, ["id", "pageviz-root"], { shadowRoots: [{ nodeId: 3, nodeType: 11, children: [frame] }] })] : [],
  },
});

/** 応答を順に返す、偽物のページ。responses は [CDP のメソッド, 応答か Error] の並び。 */
function fakePage(responses) {
  const queue = [...responses];
  const sent = [];
  const session = {
    send: vi.fn(async (method, params) => {
      sent.push(params.nodeId === undefined ? method : `${method}:${params.nodeId}`);
      const [expected, response] = queue.shift() ?? [];
      if (expected !== method) throw new Error(`想定しない呼び出し: ${method}`);
      if (response instanceof Error) throw response;
      return response;
    }),
    detach: vi.fn(async () => {}),
  };
  const newCDPSession = vi.fn(async () => session);
  const waitForTimeout = vi.fn(async () => {});
  return { page: { context: () => ({ newCDPSession }), waitForTimeout }, sent, session, newCDPSession, waitForTimeout };
}

describe("waitOverlayRevealed", () => {
  it("1 つのセッションを使い回し、.frame が見つかった後は、その属性だけを読む", async () => {
    const fake = fakePage([
      ["DOM.getDocument", documentWith(null)],
      ["DOM.getDocument", documentWith(element(7, frameStyle("clip-path: inset(0 50% 0 0);")))],
      ["DOM.getAttributes", { attributes: frameStyle("clip-path: inset(0 10% 0 0);") }],
      ["DOM.getAttributes", { attributes: frameStyle("opacity: 1; clip-path: none;") }],
    ]);
    expect(await waitOverlayRevealed(fake.page)).toBe(true);
    expect(fake.sent).toEqual(["DOM.getDocument", "DOM.getDocument", "DOM.getAttributes:7", "DOM.getAttributes:7"]);
    expect(fake.newCDPSession).toHaveBeenCalledTimes(1);
    expect(fake.session.detach).toHaveBeenCalledTimes(1);
    expect(fake.waitForTimeout).toHaveBeenCalledTimes(3);
  });

  it("要素が入れ替わって、番号が無効になったら、探し直す", async () => {
    const fake = fakePage([
      ["DOM.getDocument", documentWith(element(7, frameStyle("clip-path: inset(0);")))],
      ["DOM.getAttributes", new Error("Could not find node with given id")],
      ["DOM.getDocument", documentWith(element(9, frameStyle("clip-path: none;")))],
    ]);
    expect(await waitOverlayRevealed(fake.page)).toBe(true);
    expect(fake.sent).toEqual(["DOM.getDocument", "DOM.getAttributes:7", "DOM.getDocument"]);
  });

  it("終わらなければ、tries 回で諦めて false。セッションは閉じる", async () => {
    const fake = fakePage([1, 2, 3].map(() => ["DOM.getDocument", documentWith(null)]));
    expect(await waitOverlayRevealed(fake.page, { tries: 3, interval: 10 })).toBe(false);
    expect(fake.waitForTimeout).toHaveBeenCalledTimes(3);
    expect(fake.waitForTimeout).toHaveBeenCalledWith(10);
    expect(fake.session.detach).toHaveBeenCalledTimes(1);
  });

  it("DOM を読めないときは、例外を伝えて、セッションは閉じる", async () => {
    const fake = fakePage([["DOM.getDocument", new Error("Target closed")]]);
    await expect(waitOverlayRevealed(fake.page)).rejects.toThrow("Target closed");
    expect(fake.session.detach).toHaveBeenCalledTimes(1);
  });
});
