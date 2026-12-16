// 生成物による、組み込みの覆い隠し・差し替えへの備え。
//
// viewer は、信頼できない生成物（HTML）を、自分の文書へ書き込み、その文書を、同じスクリプトで操作する。
// 生成物は、次の 2 つの方法で、viewer が使う組み込みを、変えられる:
//   1. DOM Clobbering（#22）: 名前（name・id）をつけた要素で、document やフォームの組み込みのプロパティを、覆い隠す:
//        <img name="write">                       … document.write が、<img> になる（呼ぶと TypeError）
//        <img name="body">                        … document.body が、<img> になる
//        <form><input name="style"></form>        … form.style・form.classList・form.children などが、<input> になる
//        <form><input name="closest"></form>      … form.closest が、<input> になる
//      （Document と HTMLFormElement は、名前つきの要素が、組み込みより優先される [LegacyOverrideBuiltIns]）。
//   2. 組み込みの差し替え（#37・#4）: 生成物のスクリプトは、同じ Realm で動き、プロトタイプを差し替えられる:
//        MessageEvent.prototype の data の getter … viewer が event.data を読むと、this（イベント）から、ポートを奪う
//        MessagePort.prototype.postMessage        … viewer がリンクを伝えると、this として、ポートを受け取る
//        Function.prototype.call                  … viewer が保持した関数を call で呼ぶと、その関数（取り除きを通らない
//                                                   document.write など）を、this として受け取る
//      ポートを奪うと、利用者が図解のどこかを 1 回押すだけで、任意の URL を、新しいタブで開かせられた（#37）。
//
// 対策: このモジュールは、生成物が書き込まれる前（viewer の読み込み時）に評価される。ここで、必要な関数と
// アクセサを、プロトタイプから取り出して保持し、プロパティを引かない形（uncurryThis）で、対象を明示して呼ぶ。
// 対象の要素・文書の上のプロパティは、読まない（覆い隠されうるため）。
// あわせて、ビルドを strict にし（scripts/build.mjs）、Error.prepareStackTrace を固定する（lockStackTraces）。
// 非 strict の関数の caller・arguments や、スタックの getThis() から、呼び出し中の引数（ポートのイベント）を、辿れたため。
//
// ここにない操作（Element.prototype.querySelectorAll など）は、フォームなど、覆い隠せる要素に対して使わないこと。

// このファイルでは、プロトタイプのメソッドを、取り出して保持する（それが目的）。
// 「this を失う」ことへの警告（unbound-method）は、当てはまらない。
/* oxlint-disable typescript/unbound-method */

import { getterOf, reflectApply, uncurryThis } from "./primordials";

type Getter = (target: object) => unknown;

// プロトタイプのアクセサを取り出す。なければ（この環境にない）、対象のプロパティを、直接読む。
function accessor(proto: object, key: string): Getter {
  return getterOf(proto, key) ?? ((target) => (target as Record<string, unknown>)[key]);
}

// ---------- 文書 ----------

const getBody = accessor(Document.prototype, "body");
const getHead = accessor(Document.prototype, "head");
const getRoot = accessor(Document.prototype, "documentElement");
const getBaseUri = accessor(Node.prototype, "baseURI");

// open は、引数の違う 2 つの形がある。引数なしの形（文書を開き直す）だけを使う。
const nativeOpen = uncurryThis(Document.prototype.open as (this: Document) => Document);
const nativeWrite = uncurryThis(Document.prototype.write as (this: Document, html: string) => void);
const nativeClose = uncurryThis(Document.prototype.close);
const nativeAddListener = uncurryThis(
  EventTarget.prototype.addEventListener as (this: EventTarget, type: string, listener: EventListener, capture: boolean) => void,
);
const nativeRemoveListener = uncurryThis(
  EventTarget.prototype.removeEventListener as (this: EventTarget, type: string, listener: EventListener, capture: boolean) => void,
);

export const docBody = (doc: Document): HTMLElement | null => getBody(doc) as HTMLElement | null;
export const docHead = (doc: Document): HTMLHeadElement | null => getHead(doc) as HTMLHeadElement | null;
export const docRoot = (doc: Document): HTMLElement => getRoot(doc) as HTMLElement;
export const baseUriOf = (node: Node): string => getBaseUri(node) as string;

export function docOpen(doc: Document): void {
  nativeOpen(doc);
}
/** 置き換える前の document.write（hints.ts の取り除きを通らない）。渡す前に、filterWrite を通すこと。 */
export function docWrite(doc: Document, html: string): void {
  nativeWrite(doc, html);
}
export function docClose(doc: Document): void {
  nativeClose(doc);
}

const nativeCreateElement = uncurryThis(Document.prototype.createElement as (this: Document, tag: string) => HTMLElement);
const nativeCreateSvgElement = uncurryThis(Document.prototype.createElementNS as (
  this: Document, namespace: "http://www.w3.org/2000/svg", tag: string,
) => SVGElement);
const nativeGetElementById = uncurryThis(Document.prototype.getElementById);
export const createElementIn = (doc: Document, tag: string): HTMLElement => nativeCreateElement(doc, tag);
export const createSvgElementIn = (doc: Document, tag: string): SVGElement => nativeCreateSvgElement(doc, "http://www.w3.org/2000/svg", tag);
export const elementByIdIn = (doc: Document, id: string): HTMLElement | null => nativeGetElementById(doc, id);

export function addListener(target: EventTarget, type: string, listener: EventListener, capture = false): void {
  nativeAddListener(target, type, listener, capture);
}
export function removeListener(target: EventTarget, type: string, listener: EventListener, capture = false): void {
  nativeRemoveListener(target, type, listener, capture);
}

// ---------- イベントと、親とのポート（#37） ----------

const getMessageData = accessor(MessageEvent.prototype, "data");
const getEventTarget = accessor(Event.prototype, "target");
const nativePreventDefault = uncurryThis(Event.prototype.preventDefault);
const nativePostMessage = uncurryThis(MessagePort.prototype.postMessage as (this: MessagePort, message: unknown) => void);

/** 届いたメッセージの中身（event.data）。 */
export const messageDataOf = (event: MessageEvent): unknown => getMessageData(event);
/** イベントの対象（event.target）。 */
export const eventTargetOf = (event: Event): EventTarget | null => getEventTarget(event) as EventTarget | null;
/** 既定の動作（リンクの移動など）を、取り消す。 */
export function preventDefaultOf(event: Event): void {
  nativePreventDefault(event);
}
/** 親とのポートへ送る。 */
export function postToPort(port: MessagePort, message: unknown): void {
  nativePostMessage(port, message);
}

/**
 * V8 のスタックの API（Error.prepareStackTrace の CallSite。getThis()・getFunction() で、呼び出し中の関数と this を辿れる）を、
 * 生成物に使わせない（undefined のまま、変更不可にする）。生成物が書き込まれる前に呼ぶ。
 */
export function lockStackTraces(view: Window & typeof globalThis): void {
  try {
    Object.defineProperty(view.Error, "prepareStackTrace", { value: undefined, writable: false, configurable: false });
  } catch {
    // すでに変更不可の場合など。そのままにする
  }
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

const nativeClosest = uncurryThis(Element.prototype.closest as (this: Element, selector: string) => Element | null);
const nativeGetAttribute = uncurryThis(Element.prototype.getAttribute);
const nativeGetAttributeNS = uncurryThis(Element.prototype.getAttributeNS);
const nativeQueryAll = uncurryThis(Element.prototype.querySelectorAll as (this: Element, selector: string) => NodeListOf<Element>);
const nativeScrollIntoView = uncurryThis(Element.prototype.scrollIntoView as (this: Element) => void);
const tokenAdd = uncurryThis(DOMTokenList.prototype.add as (this: DOMTokenList, token: string) => void);
const tokenRemove = DOMTokenList.prototype.remove;
const tokenContains = uncurryThis(DOMTokenList.prototype.contains);
const styleSet = uncurryThis(CSSStyleDeclaration.prototype.setProperty as (this: CSSStyleDeclaration, name: string, value: string) => void);
const styleRemove = uncurryThis(CSSStyleDeclaration.prototype.removeProperty);

export const childrenOf = (el: Element): Element[] => Array.from(getChildren(el) as HTMLCollection);
export const localNameOf = (el: Element): string => String(getLocalName(el)).toLowerCase();
export const nextElementOf = (el: Element): Element | null => getNextElement(el) as Element | null;
export const parentElementOf = (node: Node): Element | null => getParentElement(node) as Element | null;
export const textOf = (node: Node): string => (getTextContent(node) as string | null) ?? "";

export const closestOf = (el: Element, selector: string): Element | null => nativeClosest(el, selector);
export const attributeOf = (el: Element, name: string): string | null => nativeGetAttribute(el, name);
/** 名前空間つきの属性（SVG の xlink:href など）。 */
export const attributeNsOf = (el: Element, namespace: string, name: string): string | null =>
  nativeGetAttributeNS(el, namespace, name);

// 要素かどうかの判定（#47）。`value instanceof Element` は、Element[Symbol.hasInstance] を差し替えられると、
// 偽の結果（常に false）を返し、リンクの移動の阻止が、素通りした。要素の getter（localName）は、要素でない値に
// 呼ぶと、ブラウザが TypeError を投げる（内部のブランド検査）。これは、生成物が差し替えられない。
const getLocalNameStrict = getterOf(Element.prototype, "localName");
export function isElement(value: unknown): value is Element {
  if (typeof value !== "object" || value === null) return false;
  if (getLocalNameStrict === null) return value instanceof Element; // この環境には、ない（念のため）
  try {
    getLocalNameStrict(value);
    return true;
  } catch {
    return false;
  }
}
export const queryAllOf = (el: Element, selector: string): Element[] => Array.from(nativeQueryAll(el, selector));
const nativeRect = uncurryThis(Element.prototype.getBoundingClientRect);
/** 要素の、画面（ビューポート）上の位置と大きさ。 */
export const rectOf = (el: Element): DOMRect => nativeRect(el);
const getClientHeight = accessor(Element.prototype, "clientHeight");
/**
 * 要素の内側の高さ。文書のルート（html）なら、画面の高さ（スクロールバーを除く）。
 * window.innerHeight は、生成物のスクリプトが代入で差し替えられるため（[Replaceable]）、こちらを使う。
 */
export const clientHeightOf = (el: Element): number => Number(getClientHeight(el)) || 0;
export function scrollIntoViewOf(el: Element): void {
  nativeScrollIntoView(el);
}

export function addClass(el: Element, name: string): void {
  tokenAdd(getClassList(el) as DOMTokenList, name);
}
export function removeClasses(el: Element, names: string[]): void {
  reflectApply(tokenRemove, getClassList(el) as DOMTokenList, names);
}
export function hasClass(el: Element, name: string): boolean {
  return tokenContains(getClassList(el) as DOMTokenList, name);
}

// style 属性を持つ要素（HTML・SVG）の、インラインのスタイル。持たない（MathML など）なら null。
function inlineStyleOf(el: Element): CSSStyleDeclaration | null {
  const style = el instanceof SVGElement ? getSvgStyle(el) : el instanceof HTMLElement ? getHtmlStyle(el) : null;
  return style === null || style === undefined ? null : (style as CSSStyleDeclaration);
}

/** インラインのスタイルに、プロパティ（カスタムプロパティを含む）を設定する。スタイルを持たない要素なら、何もしない。 */
export function setStyleProperty(el: Element, name: string, value: string): void {
  const style = inlineStyleOf(el);
  if (style) styleSet(style, name, value);
}
/** インラインのスタイルから、プロパティを外す。スタイルを持たない要素なら、何もしない。 */
export function removeStyleProperty(el: Element, name: string): void {
  const style = inlineStyleOf(el);
  if (style) styleRemove(style, name);
}
/** インラインのスタイルを持てる要素か。 */
export const hasInlineStyle = (el: Element): boolean => inlineStyleOf(el) !== null;
