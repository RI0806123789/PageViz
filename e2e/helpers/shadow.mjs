// ページ上のオーバーレイ（#pageviz-root。closed Shadow DOM）の中を、CDP で読む。
// closed な Shadow DOM は、ページのスクリプトからも、Playwright のセレクタからも、見えない。DevTools Protocol の
// DOM.getDocument（pierce: true）は、closed の中も含む、全体の木を返すので、テストと計測では、これを使う
// （ホストに、テスト用の印を付けない。ページに、打ち切りなどの状態を、教えないため）。

// 木の中から、条件に合う最初の要素を探す（子・Shadow DOM・iframe の文書を、すべてたどる）。
function find(node, predicate) {
  if (!node) return null;
  if (node.nodeType === 1 && predicate(node)) return node;
  for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? []), ...(node.contentDocument ? [node.contentDocument] : [])]) {
    const found = find(child, predicate);
    if (found) return found;
  }
  return null;
}

// 要素の属性（[名前, 値, 名前, 値, …] の並び）を、オブジェクトにする。
function attributesOf(node) {
  const attrs = node.attributes ?? [];
  const result = {};
  for (let i = 0; i + 1 < attrs.length; i += 2) result[attrs[i]] = attrs[i + 1];
  return result;
}

// 要素の中の文字（子孫のテキストノードを、つなぐ）。
function textOf(node) {
  if (node.nodeType === 3) return node.nodeValue ?? "";
  return [...(node.children ?? []), ...(node.shadowRoots ?? [])].map(textOf).join("");
}

// オーバーレイの Shadow DOM の中で、クラス名が className の要素（CDP の木のノード）を探す。
async function findInOverlay(session, className) {
  const { root } = await session.send("DOM.getDocument", { depth: -1, pierce: true });
  const host = find(root, (n) => attributesOf(n).id === "pageviz-root");
  if (!host) return null;
  return find({ nodeType: 11, children: [], shadowRoots: host.shadowRoots ?? [] }, (n) =>
    (attributesOf(n).class ?? "").split(/\s+/).includes(className),
  );
}

/** オーバーレイの Shadow DOM の中の、クラス名が className の要素に、フォーカスを移す（CDP の DOM.focus）。見つからなければ false。 */
export async function focusOverlayElement(page, className) {
  const session = await page.context().newCDPSession(page);
  try {
    const target = await findInOverlay(session, className);
    if (!target) return false;
    await session.send("DOM.focus", { nodeId: target.nodeId });
    return true;
  } finally {
    await session.detach().catch(() => {});
  }
}

/** オーバーレイの Shadow DOM の中の、クラス名が className の要素の、画面上の四角（CDP の DOM.getBoxModel）。なければ null。 */
export async function overlayBox(page, className) {
  const session = await page.context().newCDPSession(page);
  try {
    const target = await findInOverlay(session, className);
    if (!target) return null;
    const { model } = await session.send("DOM.getBoxModel", { nodeId: target.nodeId });
    const xs = model.border.filter((_, i) => i % 2 === 0);
    const ys = model.border.filter((_, i) => i % 2 === 1);
    return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
  } finally {
    await session.detach().catch(() => {});
  }
}

/**
 * オーバーレイの層（.layer。popover にする要素）が、Top Layer に載っているか（#106）。
 * @returns {Promise<{ found: boolean, popover?: string | null, open?: boolean }>}
 */
export async function overlayLayerState(page) {
  const session = await page.context().newCDPSession(page);
  try {
    const target = await findInOverlay(session, "layer");
    if (!target) return { found: false };
    const { object } = await session.send("DOM.resolveNode", { nodeId: target.nodeId });
    const { result } = await session.send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration: 'function () { return { popover: this.getAttribute("popover"), open: this.matches(":popover-open") }; }',
      returnByValue: true,
    });
    return { found: true, ...result.value };
  } finally {
    await session.detach().catch(() => {});
  }
}

/**
 * オーバーレイの塗り替えが終わったか。START の応答は、塗り替えの終わりを待たずに返る。終わると、結果の iframe
 * （.frame）の clip-path が none になる（src/content/overlay.ts の settle。「視覚効果を減らす」設定では、すぐ none）。
 */
export async function overlayRevealed(page) {
  const session = await page.context().newCDPSession(page);
  try {
    const frame = await findInOverlay(session, "frame");
    return frame !== null && /(^|;)\s*clip-path:\s*none\b/.test(attributesOf(frame).style ?? "");
  } finally {
    await session.detach().catch(() => {});
  }
}

/**
 * オーバーレイの Shadow DOM の中で、クラス名が className の要素を探す。
 * @returns {Promise<{ found: boolean, hidden?: boolean, text?: string }>}
 *   hidden: hidden 属性がある（表示されていない）。text: 中の文字。
 */
export async function overlayElement(page, className) {
  const session = await page.context().newCDPSession(page);
  try {
    const target = await findInOverlay(session, className);
    if (!target) return { found: false };
    return { found: true, hidden: "hidden" in attributesOf(target), text: textOf(target) };
  } finally {
    await session.detach().catch(() => {});
  }
}
