// コンテンツスクリプトが使う DOM の組み込み（#46）。ホストページの DOM Clobbering に備える。
//
// コンテンツスクリプトは Isolated World で動くので、ホストページは、こちらのプロトタイプを差し替えられない。
// しかし、名前つきの要素による「覆い隠し」は、DOM ツリーを共有するので、こちらにも効く:
//   <img name="createElement">                 … document.createElement が <img> になる（呼ぶと TypeError）
//   <form name="documentElement">              … document.documentElement が <form> になる（ホストを inert な要素の
//                                                 中に足してしまい、閉じるボタンが押せなくなる）
//   <img name="defaultView">・<img name="title"> … document.defaultView・document.title が <img> になる
//   <form><button name="remove">               … form.remove が <button> になる（本文抽出が TypeError で失敗する）
//   <form><input name="matches">               … form.matches が <input> になる
// （Document と HTMLFormElement は、名前つきの要素が、組み込みより優先される [LegacyOverrideBuiltIns]）。
//
// 対策: プロトタイプから取り出した関数・アクセサを、対象を明示して呼ぶ。文書・フォームになりうる要素については、
// 対象の上のプロパティを読まないこと（このモジュールの関数を使う）。
// 差し替え（#37）は、Isolated World では起きないので、viewer の primordials.ts ほどの備えは要らない。

// このファイルでは、プロトタイプのメソッドを、取り出して保持する（それが目的）。
/* oxlint-disable typescript/unbound-method */

import { accessorOf, uncurryThis } from "../shared/intrinsics";

// 取り出しの部品は、viewer と共通（src/shared/intrinsics.ts。#97）。
const uncurry = uncurryThis;
// プロトタイプのアクセサ（getter）。この環境になければ、対象のプロパティを、直接読む。
const getter = accessorOf;

// ---------- 文書 ----------

const getDocumentElement = getter<HTMLElement | null>(Document.prototype, "documentElement");
const getBody = getter<HTMLElement | null>(Document.prototype, "body");
const getTitle = getter<string>(Document.prototype, "title");
const getDefaultView = getter<Window | null>(Document.prototype, "defaultView");
const nativeCreateElement = uncurry(Document.prototype.createElementNS as (this: Document, ns: string, tag: string) => Element);
const nativeDocQueryAll = uncurry(
  Document.prototype.querySelectorAll as (this: Document, selectors: string) => NodeListOf<Element>,
);

export const docRoot = (doc: Document): HTMLElement | null => getDocumentElement(doc);
export const docBody = (doc: Document): HTMLElement | null => getBody(doc);
export const docTitle = (doc: Document): string => getTitle(doc);
export const docView = (doc: Document): Window | null => getDefaultView(doc);
export const createElementIn = <K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K): HTMLElementTagNameMap[K] =>
  nativeCreateElement(doc, "http://www.w3.org/1999/xhtml", tag) as HTMLElementTagNameMap[K];
export const queryAllIn = (doc: Document, selectors: string): Element[] => Array.from(nativeDocQueryAll(doc, selectors));

// ---------- フォーカス ----------

const getActiveElement = getter<Element | null>(Document.prototype, "activeElement");
const getShadowRoot = getter<ShadowRoot | null>(Element.prototype, "shadowRoot");
const getShadowActiveElement = getter<Element | null>(ShadowRoot.prototype, "activeElement");
const nativeHtmlFocus = uncurry(HTMLElement.prototype.focus as (this: HTMLElement, options?: FocusOptions) => void);
const nativeSvgFocus = uncurry(SVGElement.prototype.focus as (this: SVGElement, options?: FocusOptions) => void);

/** いまフォーカスのある要素（ページの open の Shadow DOM の中も、たどる）。 */
export function activeElementOf(doc: Document): Element | null {
  let current = getActiveElement(doc);
  for (;;) {
    const shadow = current ? getShadowRoot(current) : null;
    const inner = shadow ? getShadowActiveElement(shadow) : null;
    if (!inner) return current;
    current = inner;
  }
}

/** スクロール位置を変えずに、フォーカスを移す（form の中の <input name="focus"> で、el.focus が覆い隠されるため）。 */
export function focusElement(el: Element): void {
  try {
    if (el instanceof SVGElement) nativeSvgFocus(el, { preventScroll: true });
    else nativeHtmlFocus(el as HTMLElement, { preventScroll: true });
  } catch {
    // HTML でも SVG でもない要素（MathML など）は、移せない
  }
}

// ---------- 節・要素 ----------

const getParentElement = getter<Element | null>(Node.prototype, "parentElement");
const getOwnerDocument = getter<Document | null>(Node.prototype, "ownerDocument");
const getChildNodes = getter<NodeListOf<ChildNode>>(Node.prototype, "childNodes");
const getNodeType = getter<number>(Node.prototype, "nodeType");
const getIsConnected = getter<boolean>(Node.prototype, "isConnected");
const getTagName = getter<string>(Element.prototype, "tagName");
const nativeMatches = uncurry(Element.prototype.matches as (this: Element, selectors: string) => boolean);
const nativeClosest = uncurry(Element.prototype.closest as (this: Element, selectors: string) => Element | null);
const nativeRemove = uncurry(Element.prototype.remove as (this: Element) => void);
const nativeGetAttribute = uncurry(Element.prototype.getAttribute as (this: Element, name: string) => string | null);
const nativeElQueryAll = uncurry(
  Element.prototype.querySelectorAll as (this: Element, selectors: string) => NodeListOf<Element>,
);
const nativeCloneNode = uncurry(Node.prototype.cloneNode as (this: Node, deep?: boolean) => Node);
const nativeRemoveChild = uncurry(Node.prototype.removeChild as (this: Node, child: Node) => Node);
const nativeReplaceChildren = uncurry(Element.prototype.replaceChildren as (this: Element, ...nodes: Node[]) => void);
const nativeAppend = uncurry(Element.prototype.append as (this: Element, ...nodes: Node[]) => void);
const nativeBefore = uncurry(Element.prototype.before as (this: Element, ...nodes: Node[]) => void);
const nativeReplaceWith = uncurry(Element.prototype.replaceWith as (this: Element, ...nodes: Node[]) => void);
// style は、HTML 要素では HTMLElement.prototype にある（SVG 要素のものは、別のプロトタイプ）。
const getHtmlStyle = getter<CSSStyleDeclaration>(HTMLElement.prototype, "style");

export const parentElementOf = (node: Node): Element | null => getParentElement(node);
export const ownerDocumentOf = (node: Node): Document | null => getOwnerDocument(node);
export const childNodesOf = (node: Node): ChildNode[] => Array.from(getChildNodes(node));
export const nodeTypeOf = (node: Node): number => getNodeType(node);
export const isConnectedNode = (node: Node): boolean => getIsConnected(node);
/** 要素名（小文字）。 */
export const tagOf = (el: Element): string => getTagName(el).toLowerCase();
export const elMatches = (el: Element, selectors: string): boolean => nativeMatches(el, selectors);
export const elClosest = (el: Element, selectors: string): Element | null => nativeClosest(el, selectors);
export const elRemove = (el: Element): void => nativeRemove(el);
export const elAttribute = (el: Element, name: string): string | null => nativeGetAttribute(el, name);
export const queryAllUnder = (el: Element, selectors: string): Element[] => Array.from(nativeElQueryAll(el, selectors));
export const cloneDeep = <T extends Node>(node: T): T => nativeCloneNode(node, true) as T;
export const removeChildOf = (parent: Node, child: Node): void => {
  nativeRemoveChild(parent, child);
};
export const clearChildren = (el: Element): void => nativeReplaceChildren(el);
/** parent の末尾に、nodes を足す。 */
export const appendNodes = (parent: Element, ...nodes: Node[]): void => nativeAppend(parent, ...nodes);
/** el の直前に、nodes を入れる。 */
export const insertNodesBefore = (el: Element, ...nodes: Node[]): void => nativeBefore(el, ...nodes);
/** el を、nodes に置き換える。 */
export const replaceNodeWith = (el: Element, ...nodes: Node[]): void => nativeReplaceWith(el, ...nodes);
/** HTML 要素のインラインのスタイル（form の中の <input name="style"> で、el.style が覆い隠されるため）。 */
export const htmlStyleOf = (el: HTMLElement): CSSStyleDeclaration => getHtmlStyle(el);

// ---------- イベント ----------

const nativeAddListener = uncurry(
  EventTarget.prototype.addEventListener as (
    this: EventTarget,
    type: string,
    listener: EventListener,
    options?: AddEventListenerOptions,
  ) => void,
);
export function addListener(
  target: EventTarget,
  type: string,
  listener: EventListener,
  options?: AddEventListenerOptions,
): void {
  nativeAddListener(target, type, listener, options);
}
