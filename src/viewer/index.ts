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
  type ViewerReadyMessage,
  parseViewerMessage,
} from "../shared/messages";
import { type Drawing, startDrawing } from "./draw";
import { TRUNCATED_NOTICE, prepareDocument } from "./kit";

let drawing: Drawing | null = null;
let streaming = false; // 文書を開いたまま、追記を受けている

// 前の表示の描画が残っていれば、片付ける（タイマーなどを持ち越さない）。
function discardDrawing(): void {
  drawing?.settle();
  drawing = null;
}

// 文書を開いて、書き始める。先頭に、リンクの開き方（新しいタブ）と、図解の部品集（kit.ts）を入れる。
function openDocument(html: string): void {
  document.open();
  document.write(prepareDocument(html));
  // document.open() は、実装によって window のリスナーを消す。書き込んだ後に、登録し直す
  // （同じ関数なので、消えていなければ二重にならない）。
  window.addEventListener("message", onMessage);
}

function onMessage(event: MessageEvent): void {
  // 親（コンテンツスクリプトのいるページ）からのメッセージのみ受け付ける。
  if (event.source !== window.parent) return;
  const message = parseViewerMessage(event.data);
  if (!message) return;

  switch (message.type) {
    case VIEWER_PLAY:
      drawing?.play();
      return;

    // 追記は、書きかけの文書があるときだけ。
    case VIEWER_STREAM_CHUNK:
      if (!streaming) return;
      document.write(message.html);
      drawing?.extend();
      return;
    case VIEWER_STREAM_END:
      if (!streaming) return;
      streaming = false;
      document.write(message.truncated ? `${message.html}${TRUNCATED_NOTICE}` : message.html);
      document.close();
      drawing?.extend();
      drawing?.finish();
      return;

    case VIEWER_STREAM_START:
    case VIEWER_RENDER: {
      const isStart = message.type === VIEWER_STREAM_START;
      discardDrawing();
      openDocument(message.html);
      if (isStart) {
        // 描画前の状態を作れなかった（失敗・対象なし）ときは、そのまま完成形が見える。
        streaming = true;
        if (message.animate) drawing = startDrawing(document, { streaming: true });
      } else {
        streaming = false;
        document.close();
        if (message.animate) drawing = startDrawing(document);
      }
    }
  }
}

window.addEventListener("message", onMessage);
window.parent.postMessage({ type: VIEWER_READY } satisfies ViewerReadyMessage, "*");
