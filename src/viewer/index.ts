// サンドボックスページ（viewer.html）のスクリプト。
// コンテンツスクリプトから受け取った HTML を、この文書に書き込んで表示する。
// マニフェストの sandbox CSP により、この文書はネットワークにも拡張機能 API にも
// アクセスできない。
import { VIEWER_READY, VIEWER_RENDER } from "../shared/messages";

window.addEventListener("message", (event: MessageEvent) => {
  // 親（コンテンツスクリプトのいるページ）からのメッセージのみ受け付ける。
  if (event.source !== window.parent) return;
  const data = event.data as { type?: string; html?: unknown } | null;
  if (data?.type !== VIEWER_RENDER || typeof data.html !== "string") return;

  // リンクは新しいタブで開く（このフレーム内で遷移させない）。
  // （"<header" に誤一致しないよう、<head の直後は空白か > に限る）
  const headTag = /<head(\s[^>]*)?>/i;
  const html = headTag.test(data.html)
    ? data.html.replace(headTag, (tag) => `${tag}<base target="_blank">`)
    : `<base target="_blank">${data.html}`;

  document.open();
  document.write(html);
  document.close();
});

window.parent.postMessage({ type: VIEWER_READY }, "*");
