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

const callNative = Function.prototype.call;
const bindNative = Function.prototype.bind;

function uncurry<This, Args extends unknown[], Result>(
  fn: (this: This, ...args: Args) => Result,
): (self: This, ...args: Args) => Result {
  return Reflect.apply(bindNative, callNative, [fn]) as (self: This, ...args: Args) => Result;
}

// プロトタイプのアクセサ（getter）。この環境になければ、対象のプロパティを、直接読む。
function getter<T>(proto: object, key: string): (self: object) => T {
  const get = Object.getOwnPropertyDescriptor(proto, key)?.get;
  if (get) return uncurry(get as (this: object) => T);
  return (self) => (self as Record<string, unknown>)[key] as T;
}

// ---------- 文書 ----------

const getDocumentElement = getter<HTMLElement | null>(Document.prototype, "documentElement");
const getBody = getter<HTMLElement | null>(Document.prototype, "body");
const getTitle = getter<string>(Document.prototype, "title");
const getDefaultView = getter<Window | null>(Document.prototype, "defaultView");
const nativeCreateElement = uncurry(Document.prototype.createElement as (this: Document, tag: string) => HTMLElement);
const nativeDocQueryAll = uncurry(
  Document.prototype.querySelectorAll as (this: Document, selectors: string) => NodeListOf<Element>,
);

export const docRoot = (doc: Document): HTMLElement | null => getDocumentElement(doc);
export const docBody = (doc: Document): HTMLElement | null => getBody(doc);
export const docTitle = (doc: Document): string => getTitle(doc);
export const docView = (doc: Document): Window | null => getDefaultView(doc);
export const createElementIn = <K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K): HTMLElementTagNameMap[K] =>
  nativeCreateElement(doc, tag) as HTMLElementTagNameMap[K];
export const queryAllIn = (doc: Document, selectors: string): Element[] => Array.from(nativeDocQueryAll(doc, selectors));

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
