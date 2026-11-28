// DOM Clobbering（名前つきの要素による、組み込みのプロパティの覆い隠し）への備え。
//
// viewer は、信頼できない生成物（HTML）を、自分の文書へ書き込み、その文書を、同じスクリプトで操作する。
// 生成物が、名前（name・id）をつけた要素を置くと、document やフォームの組み込みのプロパティを、覆い隠せる:
//   <img name="write">                       … document.write が、<img> になる（呼ぶと TypeError）
//   <img name="body">                        … document.body が、<img> になる
//   <form><input name="style"></form>        … form.style・form.classList・form.children などが、<input> になる
//   <form><input name="closest"></form>      … form.closest が、<input> になる
// （Document と HTMLFormElement は、名前つきの要素が、組み込みより優先される [LegacyOverrideBuiltIns]）。
// 覆い隠されると、描画アニメーション（draw*.ts）やリンクの検査（guard.ts）が、例外で止まり、
// 図解が、隠れたまま残ったり、リンクの移動の阻止が、効かなくなったりする。
//
// 対策: このモジュールは、生成物が書き込まれる前（viewer の読み込み時）に評価される。ここで、必要な関数と
// アクセサを、プロトタイプから取り出して保持する。以後は、保持したものを、対象を明示して呼ぶ（call）。
// 対象の要素・文書の上のプロパティは、読まない（覆い隠されうるため）。
//
// ここにない操作（Element.prototype.querySelectorAll など）は、フォームなど、覆い隠せる要素に対して使わないこと。

// このファイルでは、プロトタイプのメソッドを、取り出して保持し、call・apply で、対象を明示して呼ぶ（それが目的）。
// 「this を失う」ことへの警告（unbound-method）は、当てはまらない。
/* oxlint-disable typescript/unbound-method */

type Getter = (target: object) => unknown;

// プロトタイプのアクセサを取り出す。なければ（この環境にない）、対象のプロパティを、直接読む。
function accessor(proto: object, key: string): Getter {
  const get = Object.getOwnPropertyDescriptor(proto, key)?.get;
  return get ? (target) => get.call(target) : (target) => (target as Record<string, unknown>)[key];
}

// ---------- 文書 ----------

const getBody = accessor(Document.prototype, "body");
const getHead = accessor(Document.prototype, "head");
const getRoot = accessor(Document.prototype, "documentElement");
const getBaseUri = accessor(Node.prototype, "baseURI");

// open は、引数の違う 2 つの形がある。引数なしの形（文書を開き直す）だけを使う。
const nativeOpen = Document.prototype.open as (this: Document) => Document;
const nativeWrite = Document.prototype.write;
const nativeClose = Document.prototype.close;
const nativeAddListener = EventTarget.prototype.addEventListener;
const nativeRemoveListener = EventTarget.prototype.removeEventListener;

export const docBody = (doc: Document): HTMLElement | null => getBody(doc) as HTMLElement | null;
export const docHead = (doc: Document): HTMLHeadElement | null => getHead(doc) as HTMLHeadElement | null;
export const docRoot = (doc: Document): HTMLElement => getRoot(doc) as HTMLElement;
export const baseUriOf = (node: Node): string => getBaseUri(node) as string;

export function docOpen(doc: Document): void {
  nativeOpen.call(doc);
}
export function docWrite(doc: Document, html: string): void {
  nativeWrite.call(doc, html);
}
export function docClose(doc: Document): void {
  nativeClose.call(doc);
}

const nativeCreateElement = Document.prototype.createElement as (this: Document, tag: string) => HTMLElement;
const nativeGetElementById = Document.prototype.getElementById;
export const createElementIn = (doc: Document, tag: string): HTMLElement => nativeCreateElement.call(doc, tag);
export const elementByIdIn = (doc: Document, id: string): HTMLElement | null =>
  nativeGetElementById.call(doc, id) as HTMLElement | null;

export function addListener(target: EventTarget, type: string, listener: EventListener, capture = false): void {
  nativeAddListener.call(target, type, listener, capture);
}
export function removeListener(target: EventTarget, type: string, listener: EventListener, capture = false): void {
  nativeRemoveListener.call(target, type, listener, capture);
}

// ---------- 要素 ----------

const getChildren = accessor(Element.prototype, "children");
const getLocalName = accessor(Element.prototype, "localName");
const getNextElement = accessor(Element.prototype, "nextElementSibling");
const getParentElement = accessor(Node.prototype, "parentElement");
const getTextContent = accessor(Node.prototype, "textContent");
const getClassList = accessor(Element.prototype, "classList");
// style は、HTML 要素と SVG 要素で、別のプロトタイプにある
const getHtmlStyle = accessor(HTMLElement.prototype, "style");
const getSvgStyle = accessor(SVGElement.prototype, "style");

const nativeClosest = Element.prototype.closest;
const nativeGetAttribute = Element.prototype.getAttribute;
const nativeQueryAll = Element.prototype.querySelectorAll;
const nativeScrollIntoView = Element.prototype.scrollIntoView;
const tokenAdd = DOMTokenList.prototype.add;
const tokenRemove = DOMTokenList.prototype.remove;
const tokenContains = DOMTokenList.prototype.contains;
const styleSet = CSSStyleDeclaration.prototype.setProperty;
const styleRemove = CSSStyleDeclaration.prototype.removeProperty;

export const childrenOf = (el: Element): Element[] => Array.from(getChildren(el) as HTMLCollection);
export const localNameOf = (el: Element): string => String(getLocalName(el)).toLowerCase();
export const nextElementOf = (el: Element): Element | null => getNextElement(el) as Element | null;
export const parentElementOf = (node: Node): Element | null => getParentElement(node) as Element | null;
export const textOf = (node: Node): string => (getTextContent(node) as string | null) ?? "";

export const closestOf = (el: Element, selector: string): Element | null =>
  nativeClosest.call(el, selector) as Element | null;
export const attributeOf = (el: Element, name: string): string | null => nativeGetAttribute.call(el, name);
export const queryAllOf = (el: Element, selector: string): Element[] => Array.from(nativeQueryAll.call(el, selector));
export function scrollIntoViewOf(el: Element): void {
  nativeScrollIntoView.call(el);
}

export function addClass(el: Element, name: string): void {
  tokenAdd.call(getClassList(el) as DOMTokenList, name);
}
export function removeClasses(el: Element, names: string[]): void {
  tokenRemove.apply(getClassList(el) as DOMTokenList, names);
}
export function hasClass(el: Element, name: string): boolean {
  return tokenContains.call(getClassList(el) as DOMTokenList, name);
}

// style 属性を持つ要素（HTML・SVG）の、インラインのスタイル。持たない（MathML など）なら null。
function inlineStyleOf(el: Element): CSSStyleDeclaration | null {
  const style = el instanceof SVGElement ? getSvgStyle(el) : el instanceof HTMLElement ? getHtmlStyle(el) : null;
  return style === null || style === undefined ? null : (style as CSSStyleDeclaration);
}

/** インラインのスタイルに、プロパティ（カスタムプロパティを含む）を設定する。スタイルを持たない要素なら、何もしない。 */
export function setStyleProperty(el: Element, name: string, value: string): void {
  const style = inlineStyleOf(el);
  if (style) styleSet.call(style, name, value);
}
/** インラインのスタイルから、プロパティを外す。スタイルを持たない要素なら、何もしない。 */
export function removeStyleProperty(el: Element, name: string): void {
  const style = inlineStyleOf(el);
  if (style) styleRemove.call(style, name);
}
/** インラインのスタイルを持てる要素か。 */
export const hasInlineStyle = (el: Element): boolean => inlineStyleOf(el) !== null;
