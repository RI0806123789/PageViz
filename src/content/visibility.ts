// 見えない要素・不要要素の刈り取り（#98。extract.ts から分けた）。
// 生きた DOM（計算済みのスタイルを読む）と、その複製（取り除く）を、同じ形のまま並べてたどる。
// 生きた DOM の要素には、./dom の関数を使う（DOM Clobbering。#46）。ここで作った複製（PrunedClone）だけを、
// serialize.ts が Markdown にする。
import {
  appendNodes,
  childNodesOf,
  clearChildren,
  cloneDeep,
  createElementIn,
  docView,
  elAttribute,
  elClosest,
  elMatches,
  elRemove,
  htmlStyleOf,
  insertNodesBefore,
  nodeTypeOf,
  ownerDocumentOf,
  parentElementOf,
  queryAllUnder,
  removeChildOf,
  replaceNodeWith,
  tagOf,
} from "./dom";

declare const prunedBrand: unique symbol;
/**
 * 不要要素・見えない要素を取り除いた後の複製（文書に属さない）。cleanClone（と combinePruned）だけが作る。
 * serialize.ts は、これだけを受け取る（生きた DOM を、ふつうのプロパティで読まないため。#98）。
 */
export type PrunedClone = Element & { readonly [prunedBrand]: true };

// 本文として不要な要素。複製した DOM から取り除く。
const NOISE_SELECTOR = [
  "script",
  "style",
  "noscript",
  "template",
  "rt",
  "rp",
  "rtc",
  "svg",
  "canvas",
  "iframe",
  "button:not(:is(h1,h2,h3,h4,h5,h6,[role='heading']) button)",
  "select",
  "input",
  "textarea",
  "dialog",
  "nav",
  "aside",
  "footer",
  "[hidden]",
  "[aria-hidden='true']",
  "[role='navigation']",
  "[role='banner']",
  "[role='complementary']",
  "[role='contentinfo']",
  ".ad",
  ".ads",
  ".adsbygoogle",
].join(",");

// 本文全体のラッパーにも使われるため、非表示の文字と入力部品を除いた後で判断する。
const POSSIBLE_NOISE = [
  "form",
  "[class*='advert']",
  "[id*='advert']",
  "[class*='sponsor']",
  "[class*='cookie']",
  "[id*='cookie']",
  "[class*='breadcrumb']",
].join(",");

export const HEADING_NOISE_SELECTOR = `${NOISE_SELECTOR},${POSSIBLE_NOISE}`;

function pruneWrappers(root: Element): void {
  const candidates = queryAllUnder(root, POSSIBLE_NOISE);
  if (!candidates.length) return;

  // 入れ子の候補ごとに textContent を読み直さず、下から一度だけ集計する。
  const sizes = new Map<Element, number>();
  const articleRoots = new Set<Element>();
  function measure(el: Element): number {
    let size = 0;
    if (elMatches(el, "main,article,[role='main']")) articleRoots.add(el);
    for (const node of childNodesOf(el)) {
      const type = nodeTypeOf(node);
      if (type === Node.TEXT_NODE) size += node.textContent?.trim().length ?? 0;
      if (type === Node.ELEMENT_NODE) {
        const child = node as Element;
        size += measure(child);
        if (articleRoots.has(child)) articleRoots.add(el);
      }
    }
    sizes.set(el, size);
    return size;
  }
  const total = measure(root);
  for (const el of candidates) {
    const size = sizes.get(el) ?? 0;
    // 本文と並ぶ Cookie 通知は、記事より長くても除く。フォームだけは記事本体を囲むことがある。
    const isForm = tagOf(el) === "form";
    const wrapsBody = size === total || articleRoots.has(el) || (isForm && size >= 100 && size * 2 >= total);
    if (!wrapsBody) {
      elRemove(el);
    } else if (isForm) {
      // 名前つきの子が組み込みを覆い隠せる form を serialize に渡さない。
      const wrapper = createElementIn(ownerDocumentOf(root)!, "div");
      for (const child of childNodesOf(el)) appendNodes(wrapper, child);
      replaceNodeWith(el, wrapper);
    }
  }
}

// 計算済みのスタイルを取得できない文書だけで使う。
const HIDDEN_STYLE_PATTERN =
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|content-visibility\s*:\s*hidden)\b/i;

function isHiddenByInlineStyle(el: Element): boolean {
  const style = elAttribute(el, "style");
  if (style === null) return false;
  return HIDDEN_STYLE_PATTERN.test(style);
}

// --- CSS（スタイルシート・継承を含む、計算済みのスタイル）で、利用者には見えない要素・文字 ---
// インラインの style だけでは、<style>・外部のスタイルシートで隠された文字（プロンプトインジェクションの定番）を、取り除けない。
// 計算済みのスタイルは、複製（文書に属さない）では取れないので、生きた DOM と複製を、同じ形のまま並べてたどる。
// 元のページには、何も書き込まない（読むだけ）。

// 透明とみなす不透明度（opacity の積・色のアルファ）。これ未満は、人の目には見えない（#46。以前は、ちょうど 0 だけで、
// opacity: 0.001 の文字を素通りさせた）。
const MIN_VISIBLE_ALPHA = 0.01;
// 見えるとみなす文字の大きさ（px）。これ未満は、読めない（以前は、ちょうど 0 だけで、font-size: 0.01px を素通りさせた）。
const MIN_VISIBLE_FONT_PX = 1;

// 要素の文書の window（文書の組み込みは、覆い隠せるので、./dom の getter で読む）。画面を持たない文書では、null。
function viewOf(el: Element): Window | null {
  const doc = ownerDocumentOf(el);
  return doc ? docView(doc) : null;
}

// 計算済みのスタイル。文書が画面を持たない（DOMParser で作った文書など）ときは、null。
function computedStyleOf(el: Element): CSSStyleDeclaration | null {
  const view = viewOf(el);
  if (!view) return null;
  // ページの文書の要素なら、このスクリプトの window の getComputedStyle を使う。
  return view === window ? window.getComputedStyle(el) : view.getComputedStyle(el);
}

// opacity（計算済みの値）。指定がない・読めないときは 1。
function opacityOf(style: CSSStyleDeclaration): number {
  const value = style.opacity === "" ? 1 : Number(style.opacity);
  let opacity = Number.isFinite(value) ? value : 1;
  if (style.display === "contents") return 1;
  const filter = style.filter;
  if (filter && filter !== "none") {
    for (const match of filter.matchAll(/(?:^|\s)opacity\(([^()]*)\)/gi)) {
      const amount = match[1]?.trim() ?? "";
      const alpha = parseFloat(amount) / (amount.endsWith("%") ? 100 : 1);
      if (Number.isFinite(alpha)) opacity *= Math.max(0, Math.min(1, alpha));
    }
  }
  return opacity;
}

// 回転では軸の成分が 0 になりうるため、列の長さで横・縦の倍率を測る。
function collapsed(style: CSSStyleDeclaration): boolean {
  const nearZero = (n: number): boolean => Math.abs(n) < 1e-6;
  const scale = style.scale;
  if (scale && scale !== "none") {
    const axes = scale.split(/\s+/, 2);
    if (axes.some((axis) => nearZero(parseFloat(axis) / (axis.endsWith("%") ? 100 : 1)))) return true;
  }
  const transform = style.transform;
  if (!transform || transform === "none") return false;
  const matrix = /^matrix(3d)?\(([^()]+)\)$/.exec(transform);
  if (matrix) {
    const values = matrix[2]!.split(",").map(Number);
    const stride = matrix[1] ? 4 : 2;
    return nearZero(Math.hypot(values[0]!, values[1]!)) || nearZero(Math.hypot(values[stride]!, values[stride + 1]!));
  }
  // jsdom など、行列に変換されない環境。
  const raw = /^scale(?:x|y|3d)?\(([^()]+)\)$/i.exec(transform);
  return !!raw && raw[1]!.split(",", 2).some((axis) => nearZero(parseFloat(axis)));
}

// 色のアルファ（0〜1）。計算済みの値（rgb()・rgba()・color()・oklch() などの「/ アルファ」・transparent）を読む。
// 読めない形なら 1（見えるとみなす。読めない値で、本文を消さない）。
export function colorAlpha(value: string): number {
  const color = value.trim().toLowerCase();
  if (color === "" ) return 1;
  if (color === "transparent") return 0;
  const match = /^[a-z-]+\((.*)\)$/.exec(color);
  if (!match) return 1;
  const inner = match[1] as string;
  let alpha: string | undefined;
  const slash = inner.lastIndexOf("/");
  if (slash >= 0) {
    alpha = inner.slice(slash + 1);
  } else {
    const parts = inner.split(",");
    if (parts.length === 4) alpha = parts[3];
  }
  if (alpha === undefined) return 1;
  const text = alpha.trim();
  if (text === "none") return 0;
  const number = parseFloat(text);
  if (!Number.isFinite(number)) return 1;
  return text.endsWith("%") ? number / 100 : number;
}

// text-shadow が、見える影を持つか（どれか 1 つの影の色が、透明でない）。
const SHADOW_COLOR_PATTERN = /(?:transparent|currentcolor|[a-z-]+\([^)]*\))/gi;
function hasVisibleShadow(shadow: string): boolean {
  const value = shadow.trim();
  if (value === "" || value === "none") return false;
  const colors = value.match(SHADOW_COLOR_PATTERN);
  if (!colors) return true; // 色を読めない（見えるとみなす）
  return colors.some((color) => colorAlpha(color) >= MIN_VISIBLE_ALPHA);
}

// 文字の塗り（-webkit-text-fill-color。Chrome は、color ではなく、これで文字を塗る）・縁取り・影の、どれも見えない。
function hasTransparentText(style: CSSStyleDeclaration): boolean {
  const fill = style.getPropertyValue("-webkit-text-fill-color") || style.color;
  if (colorAlpha(fill) >= MIN_VISIBLE_ALPHA) return false;
  const strokeWidth = parseFloat(style.getPropertyValue("-webkit-text-stroke-width"));
  if (Number.isFinite(strokeWidth) && strokeWidth > 0) {
    const stroke = style.getPropertyValue("-webkit-text-stroke-color") || style.color;
    if (colorAlpha(stroke) >= MIN_VISIBLE_ALPHA) return false;
  }
  return !hasVisibleShadow(style.getPropertyValue("text-shadow") || style.textShadow || "");
}

// 背景を、文字の形に切り抜いて見せる（background-clip: text。グラデーションの見出しの定番）。文字の塗りが透明でも、
// 背景が見えるので、透明な文字とはみなさない。子孫の文字も、切り抜きに使われるので、子孫にも及ぶ。
function clipsBackgroundToText(style: CSSStyleDeclaration): boolean {
  const clip = `${style.getPropertyValue("background-clip")} ${style.getPropertyValue("-webkit-background-clip")}`;
  if (!/\btext\b/.test(clip)) return false;
  const image = style.getPropertyValue("background-image");
  return (image !== "" && image !== "none") || colorAlpha(style.getPropertyValue("background-color")) >= MIN_VISIBLE_ALPHA;
}

// 要素と、その子孫のすべてが、描かれない: 箱がない（display:none）・描画の省略（content-visibility:hidden。
// hidden="until-found" もこれになる）・透明（opacity。子孫は上書きできない。祖先の opacity との積で判断する）。
const INLINE_REPLACED = new Set(["img", "video", "canvas", "iframe", "embed", "object", "input"]);
function hidesSubtree(el: Element, style: CSSStyleDeclaration, opacity: number): boolean {
  if (style.display === "none" || style.contentVisibility === "hidden" || opacity < MIN_VISIBLE_ALPHA) return true;
  // ボックスのない要素と、置換要素以外の HTML インラインには変形が適用されない。
  if (style.display === "contents") return false;
  if (style.display === "inline" && el instanceof HTMLElement && !INLINE_REPLACED.has(tagOf(el))) return false;
  return collapsed(style);
}

// 要素の「直接の文字」が、描かれない: 見えない（visibility は継承するが、子孫が上書きできる）・文字が極小・透明な文字色
// （どれも、子孫が上書きできる）。子孫は、それぞれのスタイルで、別に判断する。
// textBackground: 自分か祖先が、背景を文字の形に切り抜いている（透明な文字でも、背景が見える）。
function hidesOwnText(style: CSSStyleDeclaration, textBackground = false): boolean {
  if (isInvisible(style)) return true;
  if (style.fontSize !== "" && parseFloat(style.fontSize) < MIN_VISIBLE_FONT_PX) return true;
  return !textBackground && hasTransparentText(style);
}

function isInvisible(style: CSSStyleDeclaration): boolean {
  return style.visibility === "hidden" || style.visibility === "collapse";
}

// 祖先が、子孫ごと隠す要素か（属性で判断できるもの）。不要要素（NOISE_SELECTOR）のうち、「見えない」ことを表すものだけ
// （class・id の推測や、form・nav などは、祖先には使わない。body の class="cookie-…"、ページ全体を囲む ASP.NET の
// <form> などで、本文を丸ごと失うため）。
const HIDDEN_ANCESTOR_SELECTOR = "[hidden], [aria-hidden='true'], template, noscript";

interface Ancestry {
  /** 要素自身または祖先が、子孫ごと隠している（display:none・content-visibility:hidden・透明・hidden・aria-hidden）。 */
  hidden: boolean;
  /** 根から要素自身までの opacity の積（hidden のときは、見つけた位置までの積）。 */
  opacity: number;
  /** 祖先（要素自身は含めない）が、背景を文字の形に切り抜いている。 */
  clipsText: boolean;
}

// 要素の祖先のつながりを、根から下へ 1 回だけたどって、隠れているか・opacity の積・文字の形の切り抜きを、まとめて調べる
// （#122。以前は、隠れているかの判定・opacity の積・切り抜きの確かめで、祖先を 3 回たどっていた）。
// 隠れているかは、ルートの判定に使う（#46。以前は、祖先の display:none だけを見ていて、継承しない opacity・
// content-visibility の祖先の中の <main> を、見える本文として選んだ）。隠れていると分かったら、そこで終える。
function inspectAncestry(el: Element): Ancestry {
  let opacity = 1;
  let clipsText = false;
  const chain: Element[] = [];
  for (let node: Element | null = el; node; node = parentElementOf(node)) chain.push(node);
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const node = chain[i] as Element;
    if (node !== el && elMatches(node, HIDDEN_ANCESTOR_SELECTOR)) return { hidden: true, opacity, clipsText };
    const style = computedStyleOf(node);
    if (!style) continue;
    opacity *= opacityOf(style);
    if (hidesSubtree(node, style, opacity)) return { hidden: true, opacity, clipsText };
    if (node !== el && clipsBackgroundToText(style)) clipsText = true;
  }
  return { hidden: false, opacity, clipsText };
}

// live（生きた DOM の要素）と clone（その複製）の、子を並べてたどり、見えないものを clone から取り除く。
// 不要要素（NOISE_SELECTOR）の中は、後で、まとめて取り除くので、調べない（速度のため）。
// opacity は、live までの（live 自身を含む）opacity の積。textBackground は、祖先が背景を文字の形に切り抜いているか。
function pruneHidden(live: Element, clone: Element, opacity = 1, textBackground = false): void {
  const liveNodes = childNodesOf(live);
  // 複製の中のフォームも、名前つきの要素で childNodes を覆い隠せるので、./dom の関数で読む（#122）。
  const cloneNodes = childNodesOf(clone);
  if (liveNodes.length !== cloneNodes.length) {
    // 並びが合わない（カスタム要素のコンストラクタが、複製の子を変えた、など）。対応づけられないので、
    // 見えない文字を残さないよう、この要素の中身は、捨てる。
    clearChildren(clone);
    return;
  }
  const ownStyle = computedStyleOf(live);
  const clipped = textBackground || (ownStyle !== null && clipsBackgroundToText(ownStyle));
  const ownTextHidden = ownStyle !== null && hidesOwnText(ownStyle, clipped);

  liveNodes.forEach((liveNode, index) => {
    const cloneNode = cloneNodes[index];
    if (!cloneNode) return;
    const type = nodeTypeOf(liveNode);
    if (type === Node.TEXT_NODE) {
      if (ownTextHidden) removeChildOf(clone, cloneNode);
      return;
    }
    if (type !== Node.ELEMENT_NODE) return;

    const el = liveNode as Element;
    if (elMatches(el, NOISE_SELECTOR)) return;
    const style = computedStyleOf(el);
    // 複製ではスタイルシートを参照できないので、カスタム要素の表示種別だけを写す。
    if (style?.display && tagOf(el).includes("-") && cloneNode instanceof HTMLElement) {
      htmlStyleOf(cloneNode).display = style.display;
    }
    const childOpacity = style ? opacity * opacityOf(style) : opacity;
    if (style && hidesSubtree(el, style, childOpacity)) {
      removeChildOf(clone, cloneNode);
      return;
    }
    // 見えない <img> の代替テキスト（extractInline が [画像: …] として拾う）も、取り除く（#46）。
    if (style && isInvisible(style) && tagOf(el) === "img") {
      removeChildOf(clone, cloneNode);
      return;
    }
    pruneHidden(el, cloneNode as Element, childOpacity, clipped);
  });
}

// 要素の複製から不要要素・非表示要素を取り除く。ルート自身が非表示・不要要素なら null。
// ルートが利用者に見えるかは、インラインの style（画面を持たない文書でも判断できる）と、計算済みのスタイルで判断する。
export function cleanClone(root: Element, insideArticle = false): PrunedClone | null {
  const withoutView = !viewOf(root);
  if (elMatches(root, NOISE_SELECTOR) || (withoutView && isHiddenByInlineStyle(root))) return null;
  const ancestry = inspectAncestry(root);
  if (ancestry.hidden) return null;
  const clone = cloneDeep(root);

  // CSS で見えない要素・文字を、先に取り除く（生きた DOM と対応づけられる、複製したままの形のうちに）。
  pruneHidden(root, clone, ancestry.opacity, ancestry.clipsText);
  // 複製の中のフォームも、名前つきの要素で、remove などを覆い隠せるので、./dom の関数で取り除く。
  queryAllUnder(clone, NOISE_SELECTOR).forEach(elRemove);
  if (withoutView) {
    queryAllUnder(clone, "[style]").forEach((el) => {
      if (isHiddenByInlineStyle(el)) elRemove(el);
    });
  }
  for (const button of queryAllUnder(clone, "button")) {
    for (const child of childNodesOf(button)) insertNodesBefore(button, child);
    elRemove(button);
  }
  // header は記事の見出しを含むことがあるため、記事の外にあるものだけ除く。
  const rootIsArticle = insideArticle || tagOf(clone) === "article";
  queryAllUnder(clone, "header").forEach((el) => {
    if (!rootIsArticle && !elClosest(el, "article")) elRemove(el);
  });
  pruneWrappers(clone);
  return clone as PrunedClone;
}

/** 取り除き済みの複製を、doc の新しい <div> にまとめる（まとめた結果も、取り除き済み）。 */
export function combinePruned(doc: Document, clones: PrunedClone[]): PrunedClone {
  const wrapper = createElementIn(doc, "div");
  appendNodes(wrapper, ...clones);
  return wrapper as Element as PrunedClone;
}
