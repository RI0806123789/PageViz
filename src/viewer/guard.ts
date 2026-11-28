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

/**
 * クリックされた要素から、押されたリンク（<a href>・<area href>。SVG の <a> を含む）の、絶対 URL を取り出す。
 * リンクでなければ null。相対 URL は、baseUri（viewer では、拡張機能の URL）に対して解決される。
 */
export function clickedLinkUrl(target: EventTarget | null, baseUri: string): string | null {
  if (!(target instanceof Element)) return null;
  const href = target.closest("a[href], area[href]")?.getAttribute("href");
  if (!href) return null;
  try {
    return new URL(href, baseUri).href;
  } catch {
    return null;
  }
}
