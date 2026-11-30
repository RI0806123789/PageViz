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
// target.closest・getAttribute は、直接呼ばない。クリックされた要素が、<form><input name="closest"> のような
// フォームだと、名前つきの要素が、メソッドを覆い隠し（DOM Clobbering）、呼ぶと例外になって、リンクの移動を
// 止める処理が、効かなくなる（<a><form>…</form></a> の、フォームのクリック）。natives.ts の、保持した関数を使う。
import { attributeOf, closestOf } from "./natives";

export interface AnchorTarget {
  /** href の # の後ろ（デコードしていない） */
  raw: string;
  /** デコードしたもの（不正な % があるときは、raw と同じ） */
  decoded: string;
}

/**
 * クリックされた要素が、同一文書内のアンカーリンク（href="#..."）なら、フラグメント（# を除いた、元の形とデコードした形）を返す。
 * href="#" は、どちらも空文字。アンカーリンクでなければ null。
 */
export function clickedAnchor(target: EventTarget | null): AnchorTarget | null {
  if (!(target instanceof Element)) return null;
  const link = closestOf(target, "a[href], area[href]");
  const raw = link ? attributeOf(link, "href")?.trim() : null;
  if (!raw || !raw.startsWith("#")) return null;
  const fragment = raw.slice(1);
  try {
    return { raw: fragment, decoded: decodeURIComponent(fragment) };
  } catch {
    return { raw: fragment, decoded: fragment };
  }
}

/** clickedAnchor のデコード後の名前だけ。href="#" は空文字、アンカーリンクでなければ null。 */
export const clickedAnchorId = (target: EventTarget | null): string | null => clickedAnchor(target)?.decoded ?? null;

/**
 * クリックされた要素から、押されたリンク（<a href>・<area href>。SVG の <a> を含む）の、絶対 URL を取り出す。
 * リンクでなければ null。相対 URL は、baseUri（viewer では、拡張機能の URL）に対して解決される。
 */
export function clickedLinkUrl(target: EventTarget | null, baseUri: string): string | null {
  if (!(target instanceof Element)) return null;
  const link = closestOf(target, "a[href], area[href]");
  const href = link ? attributeOf(link, "href") : null;
  if (!href) return null;
  try {
    return new URL(href, baseUri).href;
  } catch {
    return null;
  }
}
