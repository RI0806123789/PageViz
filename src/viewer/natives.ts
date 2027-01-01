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

// プロトタイプのアクセサは accessorOf<T> で取り出す。なければ（この環境にない）、対象のプロパティを、直接読む
// （src/shared/intrinsics.ts）。型は、取り出すときに付ける（src/content/dom.ts と同じ使い方。#117）。
import { accessorOf, getterOf, listToArray, reflectApply, stringToLowerCase, toNumber, toText, uncurryThis } from "./primordials";

// ---------- 文書 ----------

const getBody = accessorOf<HTMLElement | null>(Document.prototype, "body");
const getHead = accessorOf<HTMLHeadElement | null>(Document.prototype, "head");
const getRoot = accessorOf<HTMLElement>(Document.prototype, "documentElement");
const getBaseUri = accessorOf<string>(Node.prototype, "baseURI");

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

export const docBody = (doc: Document): HTMLElement | null => getBody(doc);
export const docHead = (doc: Document): HTMLHeadElement | null => getHead(doc);
export const docRoot = (doc: Document): HTMLElement => getRoot(doc);
export const baseUriOf = (node: Node): string => getBaseUri(node);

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
export const createElementIn = <K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K): HTMLElementTagNameMap[K] =>
  nativeCreateElement(doc, tag) as HTMLElementTagNameMap[K];
export const createSvgElementIn = (doc: Document, tag: string): SVGElement => nativeCreateSvgElement(doc, "http://www.w3.org/2000/svg", tag);
export const elementByIdIn = (doc: Document, id: string): HTMLElement | null => nativeGetElementById(doc, id);

export function addListener(target: EventTarget, type: string, listener: EventListener, capture = false): void {
  nativeAddListener(target, type, listener, capture);
}
export function removeListener(target: EventTarget, type: string, listener: EventListener, capture = false): void {
  nativeRemoveListener(target, type, listener, capture);
}

// scrollTo は、window の自分のプロパティ（代入で差し替えられる）なので、読み込み時のものを保持する（#265）。
const nativeScrollTo = uncurryThis(window.scrollTo as (this: Window, x: number, y: number) => void);
/** 文書を、(x, y) の位置へスクロールする。 */
export function scrollToOf(view: Window, x: number, y: number): void {
  nativeScrollTo(view, x, y);
}

// ---------- イベントと、親とのポート（#37） ----------

const getMessageData = accessorOf<unknown>(MessageEvent.prototype, "data");
const getEventTarget = accessorOf<EventTarget | null>(Event.prototype, "target");
const nativePreventDefault = uncurryThis(Event.prototype.preventDefault);
const nativePostMessage = uncurryThis(MessagePort.prototype.postMessage as (this: MessagePort, message: unknown) => void);

/** 届いたメッセージの中身（event.data）。 */
export const messageDataOf = (event: MessageEvent): unknown => getMessageData(event);
/** イベントの対象（event.target）。 */
export const eventTargetOf = (event: Event): EventTarget | null => getEventTarget(event);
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

const getChildren = accessorOf<HTMLCollection>(Element.prototype, "children");
const getLocalName = accessorOf<string>(Element.prototype, "localName");
const getNamespace = accessorOf<string | null>(Element.prototype, "namespaceURI");
const getChildNodes = accessorOf<NodeList>(Node.prototype, "childNodes");
const getNodeType = accessorOf<number>(Node.prototype, "nodeType");
const getNextElement = accessorOf<Element | null>(Element.prototype, "nextElementSibling");
const getParentElementStrict = getterOf(Node.prototype, "parentElement");
const getTextContent = accessorOf<string | null>(Node.prototype, "textContent");
const getClassList = accessorOf<DOMTokenList>(Element.prototype, "classList");
// style は、HTML 要素と SVG 要素で、別のプロトタイプにある。要素でない値・ほかの種類の要素に呼ぶと、ブラウザが
// TypeError を投げる（ブランド検査）。instanceof（Symbol.hasInstance を差し替えられる）を使わず、これで見分ける（#117）。
const getHtmlStyleStrict = getterOf(HTMLElement.prototype, "style");
const getSvgStyleStrict = getterOf(SVGElement.prototype, "style");

// HTMLCollection・NodeList の長さと要素（length の getter・item は、生成物が差し替えられるので、読み込み時のもの）
const getCollectionLength = accessorOf<number>(HTMLCollection.prototype, "length");
const collectionItem = uncurryThis(HTMLCollection.prototype.item as (this: HTMLCollection, index: number) => Element | null);
const getNodeListLength = accessorOf<number>(NodeList.prototype, "length");
const nodeListItem = uncurryThis(NodeList.prototype.item as (this: NodeList, index: number) => Node | null);

const nativeClosest = uncurryThis(Element.prototype.closest as (this: Element, selector: string) => Element | null);
const nativeGetAttribute = uncurryThis(Element.prototype.getAttribute);
const nativeSetAttribute = uncurryThis(Element.prototype.setAttribute);
const nativeAppendChild = uncurryThis(Node.prototype.appendChild as (this: Node, child: Node) => Node);
const nativeGetAttributeNS = uncurryThis(Element.prototype.getAttributeNS);
const nativeQueryAll = uncurryThis(Element.prototype.querySelectorAll as (this: Element, selector: string) => NodeListOf<Element>);
const nativeScrollIntoView = uncurryThis(Element.prototype.scrollIntoView as (this: Element) => void);
const tokenAdd = uncurryThis(DOMTokenList.prototype.add as (this: DOMTokenList, token: string) => void);
const tokenRemove = DOMTokenList.prototype.remove;
const tokenContains = uncurryThis(DOMTokenList.prototype.contains);
const styleSet = uncurryThis(
  CSSStyleDeclaration.prototype.setProperty as (this: CSSStyleDeclaration, name: string, value: string, priority?: string) => void,
);
const styleRemove = uncurryThis(CSSStyleDeclaration.prototype.removeProperty);

export function childrenOf(el: Element): Element[] {
  const children = getChildren(el);
  return listToArray(getCollectionLength(children), (i) => collectionItem(children, i)!);
}
export const localNameOf = (el: Element): string => stringToLowerCase(toText(getLocalName(el)));
export const nextElementOf = (el: Element): Element | null => getNextElement(el);
// クリックの対象には Node 以外も来る。保持した getter のブランド検査を使い、対象のプロパティは直接読まない（#210）。
export function parentElementOf(target: EventTarget | null): Element | null {
  if (target === null || getParentElementStrict === null) return null;
  try {
    return getParentElementStrict(target) as Element | null;
  } catch {
    return null;
  }
}

export const textOf = (node: Node): string => getTextContent(node) ?? "";
/** 子ノード（要素・文字・コメント）の一覧。 */
export function childNodesOf(node: Node): Node[] {
  const nodes = getChildNodes(node);
  return listToArray(getNodeListLength(nodes), (i) => nodeListItem(nodes, i)!);
}
export const nodeTypeOf = (node: Node): number => getNodeType(node);
export const namespaceOf = (el: Element): string | null => getNamespace(el);

export const closestOf = (el: Element, selector: string): Element | null => nativeClosest(el, selector);
export const attributeOf = (el: Element, name: string): string | null => nativeGetAttribute(el, name);
/** 属性を設定する（置き換える前の setAttribute。hints.ts の検査を通らないので、生成物の値を渡さないこと）。 */
export function setAttributeOf(el: Element, name: string, value: string): void {
  nativeSetAttribute(el, name, value);
}
/** parent の末尾に、child を足す。 */
export function appendTo(parent: Node, child: Node): void {
  nativeAppendChild(parent, child);
}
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
export function queryAllOf(el: Element, selector: string): Element[] {
  const found = nativeQueryAll(el, selector);
  return listToArray(getNodeListLength(found), (i) => nodeListItem(found, i) as Element);
}
const nativeRect = uncurryThis(Element.prototype.getBoundingClientRect);
/** 要素の、画面（ビューポート）上の位置と大きさ。 */
export const rectOf = (el: Element): DOMRect => nativeRect(el);
const getClientHeight = accessorOf<number>(Element.prototype, "clientHeight");
const getClientWidth = accessorOf<number>(Element.prototype, "clientWidth");
/**
 * 要素の内側の高さ。文書のルート（html）なら、画面の高さ（スクロールバーを除く）。
 * window.innerHeight は、生成物のスクリプトが代入で差し替えられるため（[Replaceable]）、こちらを使う。
 */
export const clientHeightOf = (el: Element): number => toNumber(getClientHeight(el)) || 0;
/** 要素の内側の幅。文書のルート（html）なら、画面の幅（スクロールバーを除く）。window.innerWidth の代わり（#117）。 */
export const clientWidthOf = (el: Element): number => toNumber(getClientWidth(el)) || 0;
export function scrollIntoViewOf(el: Element): void {
  nativeScrollIntoView(el);
}

export function addClass(el: Element, name: string): void {
  tokenAdd(getClassList(el), name);
}
export function removeClasses(el: Element, names: string[]): void {
  reflectApply(tokenRemove, getClassList(el), names);
}
export function hasClass(el: Element, name: string): boolean {
  return tokenContains(getClassList(el), name);
}

// style 属性を持つ要素（HTML・SVG）の、インラインのスタイル。持たない（MathML など）なら null。
// 種類の判定は、getter のブランド検査（TypeError）で行う。HTMLElement・SVGElement の [Symbol.hasInstance] を
// 差し替えられても、空振りしない（#117）。
function styleByBrand(get: ((self: unknown) => unknown) | null, el: Element): CSSStyleDeclaration | null {
  if (get === null) return null;
  try {
    const style = get(el);
    return style === null || style === undefined ? null : (style as CSSStyleDeclaration);
  } catch {
    return null;
  }
}
function inlineStyleOf(el: Element): CSSStyleDeclaration | null {
  return styleByBrand(getHtmlStyleStrict, el) ?? styleByBrand(getSvgStyleStrict, el);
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

/** インラインのスタイルに、!important で設定する（生成物の <style> の !important やアニメーションにも勝つ）。 */
export function setImportantStyle(el: Element, name: string, value: string): void {
  const style = inlineStyleOf(el);
  if (style) styleSet(style, name, value, "important");
}

/** インラインの指定 1 つ（value が空なら、指定なし）。 */
export interface InlineValue {
  value: string;
  priority: string;
}
const styleGet = uncurryThis(CSSStyleDeclaration.prototype.getPropertyValue as (this: CSSStyleDeclaration, name: string) => string);
const stylePriority = uncurryThis(CSSStyleDeclaration.prototype.getPropertyPriority as (this: CSSStyleDeclaration, name: string) => string);
/** インラインのスタイルの、プロパティの値と優先度を読む（計算済みの値ではない）。 */
export function inlineValueOf(el: Element, name: string): InlineValue {
  const style = inlineStyleOf(el);
  return style ? { value: styleGet(style, name), priority: stylePriority(style, name) } : { value: "", priority: "" };
}
/** inlineValueOf で読んだ指定に戻す（指定がなかったなら、外す）。 */
export function restoreInlineValue(el: Element, name: string, { value, priority }: InlineValue): void {
  const style = inlineStyleOf(el);
  if (!style) return;
  if (value === "") styleRemove(style, name);
  else styleSet(style, name, value, priority);
}

// ---------- 計算済みのスタイルと、配色 ----------

// getComputedStyle は、window の自分のプロパティ（代入で差し替えられる）なので、読み込み時のものを保持する。
const nativeComputedStyle = uncurryThis(window.getComputedStyle as (this: Window, el: Element) => CSSStyleDeclaration);
/** el の計算済みのスタイルを読む関数（名前は、CSS の書き方。カスタムプロパティも読める）。 */
export function computedStyleOf(el: Element): (name: string) => string {
  const style = nativeComputedStyle(window, el);
  return (name) => styleGet(style, name);
}

/**
 * ダークモードかを答える関数を返し、切り替わったら onChange を呼ぶ。生成物が書き込まれる前に呼ぶ（matchMedia を、
 * 読み込み時のものにするため）。matchMedia のない環境では、常にライト。
 */
export function watchDarkScheme(view: Window, onChange: () => void): () => boolean {
  if (typeof view.matchMedia !== "function") return () => false;
  const query = view.matchMedia("(prefers-color-scheme: dark)");
  const matches = accessorOf<boolean>(Object.getPrototypeOf(query) as object, "matches");
  addListener(query, "change", onChange);
  return () => matches(query);
}

/**
 * 続けて呼ばれたら、最後の呼び出しから delayMs 後に 1 回だけ run を実行する関数を返す（ウィンドウ幅の変化など。#304）。
 * 生成物が書き込まれる前に呼ぶ（タイマーの関数を、読み込み時のものにするため）。
 */
export function debounceOn(view: Window, run: () => void, delayMs: number): () => void {
  const setTimer = view.setTimeout.bind(view);
  const clearTimer = view.clearTimeout.bind(view);
  let timer: number | undefined;
  return () => {
    clearTimer(timer);
    timer = setTimer(run, delayMs);
  };
}
