// 見えない要素・不要要素の刈り取り（#98。extract.ts から分けた）。
// 生きた DOM（計算済みのスタイルを読む）と、その複製（取り除く）を、同じ形のまま並べてたどる。
// 生きた DOM の要素には、./dom の関数を使う（DOM Clobbering。#46）。ここで作った複製（PrunedClone）だけを、
// serialize.ts が Markdown にする。スタイルの値の解釈（見えないかの判断）は visibilityCss.ts（#269）。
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
import { clipsBackgroundToText, IDENTITY, type Transform, transformOf, textScale, hidesOwnText, hidesSubtree, isInvisible, opacityOf } from "./visibilityCss";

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

// contenteditable は空・true・plaintext-only で有効。未指定・無効な値なら親の状態を引き継ぐ。
// 本文候補や見出しの外にある編集欄も調べ、内側で false に戻した部分は残す（#288）。
const EDITABLE = '[contenteditable=""], [contenteditable="true" i], [contenteditable="plaintext-only" i]';
const READ_ONLY = '[contenteditable="false" i]';

export function isEditable(el: Element): boolean {
  const boundary = elClosest(el, `${EDITABLE}, ${READ_ONLY}`);
  return boundary !== null && !elMatches(boundary, READ_ONLY);
}

// 名前つきの子が組み込みを覆い隠せる form を、本文ルートの場合も serialize に渡さない。
function unwrapForm(form: Element): Element {
  const wrapper = createElementIn(ownerDocumentOf(form)!, "div");
  for (const child of childNodesOf(form)) appendNodes(wrapper, child);
  return wrapper;
}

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
      replaceNodeWith(el, unwrapForm(el));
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

// 祖先が、子孫ごと隠す要素か（属性で判断できるもの）。不要要素（NOISE_SELECTOR）のうち、「見えない」ことを表すものだけ
// （class・id の推測や、form・nav などは、祖先には使わない。body の class="cookie-…"、ページ全体を囲む ASP.NET の
// <form> などで、本文を丸ごと失うため）。
const HIDDEN_ANCESTOR_SELECTOR = "[hidden], [aria-hidden='true'], template, noscript";

// 折りたたみは子の計算済みスタイルに現れない。閉じた details では直下の最初の summary だけが見える（#211）。
function isClosedDetails(el: Element): boolean {
  return tagOf(el) === "details" && !elMatches(el, "[open]");
}

function firstSummary(nodes: ChildNode[]): ChildNode | undefined {
  return nodes.find((node) => nodeTypeOf(node) === Node.ELEMENT_NODE && tagOf(node as Element) === "summary");
}

interface Ancestry {
  /** 要素自身または祖先が、子孫ごと隠している（display:none・content-visibility:hidden・透明・hidden・aria-hidden）。 */
  hidden: boolean;
  /** 根から要素自身までの opacity の積（hidden のときは、見つけた位置までの積）。 */
  opacity: number;
  /** 根から要素自身までの変形と zoom による合成行列。 */
  scale: Transform;
  /** 祖先（要素自身は含めない）が、背景を文字の形に切り抜いている。 */
  clipsText: boolean;
}

// 要素の祖先のつながりを、根から下へ 1 回だけたどって、隠れているか・opacity の積・文字の形の切り抜きを、まとめて調べる
// （#122。以前は、隠れているかの判定・opacity の積・切り抜きの確かめで、祖先を 3 回たどっていた）。
// 隠れているかは、ルートの判定に使う（#46。以前は、祖先の display:none だけを見ていて、継承しない opacity・
// content-visibility の祖先の中の <main> を、見える本文として選んだ）。隠れていると分かったら、そこで終える。
function inspectAncestry(el: Element): Ancestry {
  let opacity = 1;
  let scale = IDENTITY;
  let clipsText = false;
  const chain: Element[] = [];
  for (let node: Element | null = el; node; node = parentElementOf(node)) chain.push(node);
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const node = chain[i] as Element;
    if (node !== el && elMatches(node, HIDDEN_ANCESTOR_SELECTOR)) return { hidden: true, opacity, scale, clipsText };
    if (node !== el && isClosedDetails(node) && chain[i - 1] !== firstSummary(childNodesOf(node))) {
      return { hidden: true, opacity, scale, clipsText };
    }
    const style = computedStyleOf(node);
    if (!style) continue;
    opacity *= opacityOf(style);
    scale = transformOf(node, style, scale);
    if (hidesSubtree(node, style, opacity, scale)) return { hidden: true, opacity, scale, clipsText };
    if (node !== el && clipsBackgroundToText(style)) clipsText = true;
  }
  return { hidden: false, opacity, scale, clipsText };
}

// live（生きた DOM の要素）と clone（その複製）の、子を並べてたどり、見えないものを clone から取り除く。
// 不要要素（NOISE_SELECTOR）の中は、後で、まとめて取り除くので、調べない（速度のため）。
// opacity は、live までの（live 自身を含む）opacity の積。textBackground は、祖先が背景を文字の形に切り抜いているか。
// ownStyle は、live の計算済みのスタイル。親が子を判定するときに取ったものを、そのまま受け取る（取り直さない。#306）。
function pruneHidden(
  live: Element,
  clone: Element,
  ownStyle: CSSStyleDeclaration | null,
  opacity: number,
  scale: Transform,
  textBackground: boolean,
  editable: boolean,
): void {
  const liveNodes = childNodesOf(live);
  // 複製の中のフォームも、名前つきの要素で childNodes を覆い隠せるので、./dom の関数で読む（#122）。
  const cloneNodes = childNodesOf(clone);
  if (liveNodes.length !== cloneNodes.length) {
    // 並びが合わない（カスタム要素のコンストラクタが、複製の子を変えた、など）。対応づけられないので、
    // 見えない文字を残さないよう、この要素の中身は、捨てる。
    clearChildren(clone);
    return;
  }
  const clipped = textBackground || (ownStyle !== null && clipsBackgroundToText(ownStyle));
  const ownTextHidden = editable || (ownStyle !== null && hidesOwnText(ownStyle, clipped, textScale(scale)));
  const closed = isClosedDetails(live);
  const summary = closed ? firstSummary(liveNodes) : undefined;

  liveNodes.forEach((liveNode, index) => {
    const cloneNode = cloneNodes[index];
    if (!cloneNode) return;
    if (closed && liveNode !== summary) {
      removeChildOf(clone, cloneNode);
      return;
    }
    const type = nodeTypeOf(liveNode);
    if (type === Node.TEXT_NODE) {
      if (ownTextHidden) removeChildOf(clone, cloneNode);
      return;
    }
    if (type !== Node.ELEMENT_NODE) return;

    const el = liveNode as Element;
    if (elMatches(el, NOISE_SELECTOR)) return;
    const childEditable = editable ? !elMatches(el, READ_ONLY) : elMatches(el, EDITABLE);
    // 編集不可の子孫がない編集欄はまとめて外す。表の行・セルとリスト項目は、
    // 結合セルの位置と項目番号を保つため、要素を残して下書きの文字・画像だけを除く。
    if (!editable && childEditable && !elMatches(el, "tr, th, td, li") && !queryAllUnder(el, READ_ONLY).length) {
      removeChildOf(clone, cloneNode);
      return;
    }
    const style = computedStyleOf(el);
    // 複製ではスタイルシートを参照できないので、カスタム要素の表示種別だけを写す。
    if (style?.display && tagOf(el).includes("-") && cloneNode instanceof HTMLElement) {
      htmlStyleOf(cloneNode).display = style.display;
    }
    const childOpacity = style ? opacity * opacityOf(style) : opacity;
    const childScale = style ? transformOf(el, style, scale) : scale;
    if (style && hidesSubtree(el, style, childOpacity, childScale)) {
      removeChildOf(clone, cloneNode);
      return;
    }
    // 見えない <img> の代替テキスト（extractInline が [画像: …] として拾う）も、取り除く（#46）。
    if ((childEditable || (style && isInvisible(style))) && tagOf(el) === "img") {
      removeChildOf(clone, cloneNode);
      return;
    }
    pruneHidden(el, cloneNode as Element, style, childOpacity, childScale, clipped, childEditable);
  });
}

// 要素の複製から不要要素・非表示要素を取り除く。ルート自身が非表示・不要要素なら null。
// ルートが利用者に見えるかは、インラインの style（画面を持たない文書でも判断できる）と、計算済みのスタイルで判断する。
export function cleanClone(root: Element, insideArticle = false): PrunedClone | null {
  const withoutView = !viewOf(root);
  if (elMatches(root, NOISE_SELECTOR) || (withoutView && isHiddenByInlineStyle(root))) return null;
  const ancestry = inspectAncestry(root);
  if (ancestry.hidden) return null;
  const editable = isEditable(root);
  if (editable && !queryAllUnder(root, READ_ONLY).length) return null;
  const clone = cloneDeep(root);

  // CSS で見えない要素・文字を、先に取り除く（生きた DOM と対応づけられる、複製したままの形のうちに）。
  pruneHidden(root, clone, computedStyleOf(root), ancestry.opacity, ancestry.scale, ancestry.clipsText, editable);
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
  // header は記事の見出しを含むことがあるため、記事の外にあるものだけ除く。本文の領域（main・role="main"）の中で
  // 見出しを含むものは、その本文の題名・リード文なので残す（#318）。
  const rootIsArticle = insideArticle || tagOf(clone) === "article";
  queryAllUnder(clone, "header").forEach((el) => {
    if (rootIsArticle || elClosest(el, "article")) return;
    if (elClosest(el, "main, [role='main']") && queryAllUnder(el, "h1, h2, h3, h4, h5, h6, [role='heading']").length > 0) return;
    elRemove(el);
  });
  pruneWrappers(clone);
  return (tagOf(clone) === "form" ? unwrapForm(clone) : clone) as PrunedClone;
}

/** 取り除き済みの複製を、doc の新しい <div> にまとめる（まとめた結果も、取り除き済み）。 */
export function combinePruned(doc: Document, clones: PrunedClone[]): PrunedClone {
  const wrapper = createElementIn(doc, "div");
  appendNodes(wrapper, ...clones);
  return wrapper as Element as PrunedClone;
}
