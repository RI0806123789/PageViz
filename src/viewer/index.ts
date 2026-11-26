// サンドボックスページ（viewer.html）のスクリプト。
// コンテンツスクリプトから受け取った HTML を、この文書に書き込んで表示する。
// マニフェストの sandbox CSP により、この文書はネットワークにも拡張機能 API にも
// アクセスできない。
//
// 表示は 2 段。VIEWER_RENDER で書き込むとき、animate が true なら図表を描画前の状態にして待つ
// （見えるのは背景のキャンバスだけ）。親が上から下への塗り替えを終えて VIEWER_PLAY を送ると、描いていく。
import { VIEWER_PLAY, VIEWER_READY, VIEWER_RENDER } from "../shared/messages";
import { type Drawing, startDrawing } from "./draw";

let drawing: Drawing | null = null;

function onMessage(event: MessageEvent): void {
  // 親（コンテンツスクリプトのいるページ）からのメッセージのみ受け付ける。
  if (event.source !== window.parent) return;
  const data = event.data as { type?: string; html?: unknown; animate?: unknown } | null;

  if (data?.type === VIEWER_PLAY) {
    drawing?.play();
    return;
  }
  if (data?.type !== VIEWER_RENDER || typeof data.html !== "string") return;

  // 前の表示の描画が残っていれば、片付ける（タイマーなどを持ち越さない）。
  drawing?.settle();
  drawing = null;

  // リンクは新しいタブで開く（このフレーム内で遷移させない）。
  // （"<header" に誤一致しないよう、<head の直後は空白か > に限る）
  const headTag = /<head(\s[^>]*)?>/i;
  const html = headTag.test(data.html)
    ? data.html.replace(headTag, (tag) => `${tag}<base target="_blank">`)
    : `<base target="_blank">${data.html}`;

  document.open();
  document.write(html);
  document.close();
  // document.open() は、実装によって window のリスナーを消す。書き込んだ後に、登録し直す
  // （同じ関数なので、消えていなければ二重にならない）。
  window.addEventListener("message", onMessage);

  // 描画前の状態を作れなかった（失敗・対象なし）ときは、そのまま完成形が見える。
  if (data.animate === true) drawing = startDrawing(document);
}

window.addEventListener("message", onMessage);
window.parent.postMessage({ type: VIEWER_READY }, "*");
