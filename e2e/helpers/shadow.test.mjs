// e2e/helpers/shadow.mjs の、CDP のセッションの開閉（#299）と、waitOverlayRevealed（計測が、塗り替えの終わりを待つ。#268）。
// CDP は、偽物に差し替える。
import { describe, expect, it, vi } from "vitest";
import {
  focusOverlayElement,
  overlayBox,
  overlayElement,
  overlayLayerState,
  overlayRevealed,
  waitOverlayRevealed,
} from "./shadow.mjs";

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

// 6 つの関数は、どれも、CDP のセッションを 1 つ開いて、成功でも例外でも、1 回だけ閉じる（#299）。
const overlayDocument = {
  root: {
    nodeId: 1,
    nodeType: 9,
    children: [
      element(2, ["id", "pageviz-root"], {
        shadowRoots: [{ nodeId: 3, nodeType: 11, children: [element(5, ["class", "layer"]), element(7, frameStyle("clip-path: none;"))] }],
      }),
    ],
  },
};
const found = ["DOM.getDocument", overlayDocument];

// [関数名, 呼び出し, 成功するときの CDP の応答の並び, 戻り値]
const sessionCases = [
  ["focusOverlayElement", (page) => focusOverlayElement(page, "layer"), [found, ["DOM.focus", {}]], true],
  [
    "overlayBox",
    (page) => overlayBox(page, "layer"),
    [found, ["DOM.getBoxModel", { model: { border: [1, 2, 11, 2, 11, 22, 1, 22] } }]],
    { left: 1, top: 2, right: 11, bottom: 22 },
  ],
  [
    "overlayLayerState",
    (page) => overlayLayerState(page),
    [
      found,
      ["DOM.resolveNode", { object: { objectId: "o" } }],
      ["Runtime.callFunctionOn", { result: { value: { popover: "manual", open: true } } }],
    ],
    { found: true, popover: "manual", open: true },
  ],
  ["overlayRevealed", (page) => overlayRevealed(page), [found], true],
  ["waitOverlayRevealed", (page) => waitOverlayRevealed(page), [found], true],
  ["overlayElement", (page) => overlayElement(page, "layer"), [found], { found: true, hidden: false, text: "" }],
];

describe.each(sessionCases)("%s の CDP のセッション", (_name, call, responses, expected) => {
  it("成功したら、開いた 1 つを、1 回だけ閉じる", async () => {
    const fake = fakePage(responses);
    expect(await call(fake.page)).toEqual(expected);
    expect(fake.newCDPSession).toHaveBeenCalledTimes(1);
    expect(fake.session.detach).toHaveBeenCalledTimes(1);
  });

  it("どの呼び出しが失敗しても、元の例外を伝えて、1 回だけ閉じる", async () => {
    for (let failAt = 0; failAt < responses.length; failAt += 1) {
      const error = new Error(`Target closed at ${failAt}`);
      const fake = fakePage([...responses.slice(0, failAt), [responses[failAt][0], error]]);
      await expect(call(fake.page)).rejects.toBe(error);
      expect(fake.session.detach).toHaveBeenCalledTimes(1);
    }
  });

  it("閉じるのに失敗しても、戻り値と元の例外は変わらない", async () => {
    const ok = fakePage(responses);
    ok.session.detach.mockRejectedValue(new Error("detach failed"));
    expect(await call(ok.page)).toEqual(expected);

    const error = new Error("Target closed");
    const ng = fakePage([["DOM.getDocument", error]]);
    ng.session.detach.mockRejectedValue(new Error("detach failed"));
    await expect(call(ng.page)).rejects.toBe(error);
  });
});
