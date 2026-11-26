// サンドボックスページ（viewer.html）のスクリプト。
// コンテンツスクリプトから受け取った HTML を、この文書に書き込んで表示する。
// マニフェストの sandbox CSP により、この文書はネットワークにも拡張機能 API にも
// アクセスできない。
//
// 表示は 2 通り。
//  - 一括（VIEWER_RENDER）: 完成した HTML を、1 回で書き込む。
//  - 逐次（VIEWER_STREAM_START → VIEWER_STREAM_CHUNK → VIEWER_STREAM_END）: 文書を開いたまま、完結した単位ごとに
//    追記する（document.write）。開いたままの <main> などの入れ物の中に、後の単位が入るので、一括で解釈したときと
//    同じ構造になる。生成物の <script> も、書き込まれたときに実行される。
//
// どちらも、animate が true なら、図表を描画前の状態にして待つ（見えるのは背景のキャンバスだけ）。
// 親が上から下への塗り替えを終えて VIEWER_PLAY を送ると、描いていく。
import {
  VIEWER_PLAY,
  VIEWER_RENDER,
  VIEWER_READY,
  VIEWER_STREAM_CHUNK,
  VIEWER_STREAM_END,
  VIEWER_STREAM_START,
} from "../shared/messages";
import { type Drawing, startDrawing } from "./draw";

let drawing: Drawing | null = null;
let streaming = false; // 文書を開いたまま、追記を受けている

// 応答が長すぎて、途中で打ち切られたときに、画面の最後に示す。生成物が定義する変数があれば使い、なければ既定の色にする。
const TRUNCATED_NOTICE = `<p class="pv-notice" role="status" style="max-width:960px;margin:32px auto;padding:12px 16px;border:1px solid var(--border,#9a9a9a);border-radius:8px;background:var(--surface,transparent);color:var(--muted,#666);font:14px/1.6 system-ui,sans-serif;text-align:center">ここで打ち切られました（応答が長すぎたため、続きは表示できません）。</p>`;

// リンクは新しいタブで開く（このフレーム内で遷移させない）。
// （"<header" に誤一致しないよう、<head の直後は空白か > に限る）
function withBase(html: string): string {
  const headTag = /<head(\s[^>]*)?>/i;
  return headTag.test(html)
    ? html.replace(headTag, (tag) => `${tag}<base target="_blank">`)
    : `<base target="_blank">${html}`;
}

// 前の表示の描画が残っていれば、片付ける（タイマーなどを持ち越さない）。
function discardDrawing(): void {
  drawing?.settle();
  drawing = null;
}

// 文書を開いて、書き始める。
function openDocument(html: string): void {
  document.open();
  document.write(withBase(html));
  // document.open() は、実装によって window のリスナーを消す。書き込んだ後に、登録し直す
  // （同じ関数なので、消えていなければ二重にならない）。
  window.addEventListener("message", onMessage);
}

interface ViewerMessage {
  type?: string;
  html?: unknown;
  animate?: unknown;
  truncated?: unknown;
}

function onMessage(event: MessageEvent): void {
  // 親（コンテンツスクリプトのいるページ）からのメッセージのみ受け付ける。
  if (event.source !== window.parent) return;
  const data = event.data as ViewerMessage | null;

  if (data?.type === VIEWER_PLAY) {
    drawing?.play();
    return;
  }

  // 追記は、書きかけの文書があるときだけ。
  if (data?.type === VIEWER_STREAM_CHUNK && typeof data.html === "string") {
    if (!streaming) return;
    document.write(data.html);
    drawing?.extend();
    return;
  }
  if (data?.type === VIEWER_STREAM_END && typeof data.html === "string") {
    if (!streaming) return;
    streaming = false;
    document.write(data.truncated === true ? `${data.html}${TRUNCATED_NOTICE}` : data.html);
    document.close();
    drawing?.extend();
    drawing?.finish();
    return;
  }

  const isStart = data?.type === VIEWER_STREAM_START;
  if ((!isStart && data?.type !== VIEWER_RENDER) || typeof data?.html !== "string") return;

  discardDrawing();
  openDocument(data.html);
  if (isStart) {
    // 描画前の状態を作れなかった（失敗・対象なし）ときは、そのまま完成形が見える。
    streaming = true;
    if (data.animate === true) drawing = startDrawing(document, { streaming: true });
  } else {
    streaming = false;
    document.close();
    if (data.animate === true) drawing = startDrawing(document);
  }
}

window.addEventListener("message", onMessage);
window.parent.postMessage({ type: VIEWER_READY }, "*");
