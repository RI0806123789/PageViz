// viewer の中で動く、AI が生成した HTML/JS の、リンクの扱い。
//
// 生成物の中のリンクは、文書の中では、移動させない（ポップアップは、sandbox で許さない）。
// 利用者本人のクリックだけを、親に伝え、親が、新しいタブで開く（viewer/index.ts）。
// 「ページの移動」で、ページ由来のデータが URL に載って外へ出る経路の防止は、ここではなく、
// 殻のページ（shell.html）の CSP frame-src が担う（src/shell/index.ts に、理由）。
// なお、Navigation API（window.navigation の navigate イベント）での取り消しは、試したが、sandbox の
// 文書（不透明なオリジン）では、移動の試みで、イベントが発火しないため、使えない（e2e/security.mjs で確かめた）。
//
// DOM 以外の何にも依存しない（単体テストできる）。
//
// この関数が使う組み込みは、すべて、生成物が書き込まれる前に、保持したものにする（#47）。viewer と生成物は、同じ Realm で
// 動くので、生成物は、次を差し替えて、リンクの扱いを、すり替えられた:
//   - window.URL・URL.prototype の href・protocol           … 内部の #アンカー のクリックを、任意の外部 URL を開く依頼にする
//   - String.prototype の startsWith・trim・slice、decodeURIComponent … 「アンカーではない」と判定させる
//   - Element[Symbol.hasInstance]                            … target instanceof Element を、常に false にして、
//                                                              preventDefault の前に、処理を終わらせる（移動が、素通りする）
// natives.ts（要素・属性）と primordials.ts（URL・文字列）の関数だけを使う。target.closest・getAttribute・instanceof・
// new URL・String のメソッドは、直接呼ばない。クリックされた要素が、<form><input name="closest"> のようなフォームだと、
// 名前つきの要素が、メソッドを覆い隠し（DOM Clobbering）、呼ぶと例外になって、リンクの移動を止める処理が、効かなくなる
// （<a><form>…</form></a> の、フォームのクリック）。
import { MAX_LINK_CHARS } from "../shared/messages";
import { attributeNsOf, attributeOf, closestOf, isElement, parentElementOf } from "./natives";
import { decodeUriComponent, parseUrl, stringCharCodeAt, stringSlice, trimUrlSpaces } from "./primordials";

export interface AnchorTarget {
  /** href の # の後ろ（デコードしていない） */
  raw: string;
  /** デコードしたもの（不正な % があるときは、raw と同じ） */
  decoded: string;
}

const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";
const CODE_HASH = 35; // #

// リンクのリンク先。SVG の <a> は、href のほかに、古い書き方の xlink:href も使う（#47。<a xlink:href> は、href を見るだけの
// 検査を、すり抜けて、押すと viewer が移動した）。SVG2 と同じく、href を優先する。属性がなければ null。
function hrefOf(link: Element): string | null {
  return attributeOf(link, "href") ?? attributeNsOf(link, XLINK_NAMESPACE, "href");
}

/**
 * クリックされた要素から辿れる、いちばん近いリンク（href か xlink:href を持つ <a>・<area>。SVG の <a> を含む）。
 * リンクの外・href のない <a>・要素でない対象は、null。
 */
export function linkOf(target: EventTarget | null): Element | null {
  if (!isElement(target)) return null;
  // <a> と <area> は、href がなくても候補にし（xlink:href を持つかもしれない）、持たなければ、外側の候補へ進む。
  let candidate = closestOf(target, "a, area");
  while (candidate !== null) {
    if (hrefOf(candidate) !== null) return candidate;
    const parent = parentElementOf(candidate);
    candidate = parent === null ? null : closestOf(parent, "a, area");
  }
  return null;
}

/** クリックされた要素が、リンクの中か。リンクなら、URL が、解釈できても、できなくても、既定の移動を止めること。 */
export const isLinkClick = (target: EventTarget | null): boolean => linkOf(target) !== null;

/**
 * クリックされた要素が、同一文書内のアンカーリンク（href="#..."）なら、フラグメント（# を除いた、元の形とデコードした形）を返す。
 * href="#" は、どちらも空文字。アンカーリンクでなければ null。
 */
export function clickedAnchor(target: EventTarget | null): AnchorTarget | null {
  const link = linkOf(target);
  const href = link === null ? null : hrefOf(link);
  if (href === null) return null;
  // 前後の C0 制御文字・空白は、URL の解釈と同じく、取り除く（先頭の # を、見落とさない）。
  const raw = trimUrlSpaces(href);
  if (raw.length === 0 || stringCharCodeAt(raw, 0) !== CODE_HASH) return null;
  const fragment = stringSlice(raw, 1);
  try {
    return { raw: fragment, decoded: decodeUriComponent(fragment) };
  } catch {
    return { raw: fragment, decoded: fragment };
  }
}

/** clickedAnchor のデコード後の名前だけ。href="#" は空文字、アンカーリンクでなければ null。 */
export const clickedAnchorId = (target: EventTarget | null): string | null => clickedAnchor(target)?.decoded ?? null;

/**
 * クリックされた要素から、押されたリンク（<a href>・<area href>・SVG の <a xlink:href>）の、絶対 URL を取り出す。
 * リンクでなければ null。相対 URL は、baseUri（viewer では、拡張機能の URL）に対して解決される。
 * 解釈できない URL も null（そのクリックを止めるかは、isLinkClick で決める）。
 */
export function clickedLinkUrl(target: EventTarget | null, baseUri: string): string | null {
  const link = linkOf(target);
  const href = link === null ? null : hrefOf(link);
  if (href === null) return null;
  return parseUrl(href, baseUri)?.href ?? null;
}

/**
 * 親に伝えてよい URL か（http・https の絶対 URL で、MAX_LINK_CHARS 以内）。よければ、解釈した形を返す。
 * 親（コンテンツスクリプト）も、受け取った URL を、もう一度、検査する（messages.ts の parseViewerOpenLink）。
 * ここの検査は、viewer の中で、開けないものを、送らないための、手前の検査。
 */
export function openableUrl(url: string): string | null {
  if (url.length === 0 || url.length > MAX_LINK_CHARS) return null;
  const parsed = parseUrl(url);
  return parsed !== null && (parsed.protocol === "http:" || parsed.protocol === "https:") ? parsed.href : null;
}
