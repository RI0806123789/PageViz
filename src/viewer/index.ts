// サンドボックスページ（viewer.html）のスクリプト。
// コンテンツスクリプトから受け取った HTML を、この文書に書き込んで表示する。
// マニフェストの sandbox CSP により、この文書はネットワークにも拡張機能 API にも
// アクセスできない。
//
// 接続（shared/messages.ts の先頭に、手順と理由）: 親が、iframe の URL のフラグメントに入れたトークンと、
// MessagePort を、VIEWER_INIT で 1 回だけ送ってくる。トークンが一致したときだけ、そのポートを使う。
// 以後のやりとりは、すべてポートの上。ホストページの window には、何も出さない（以前は、準備ができたことを
// window.parent.postMessage(…, "*") で出していて、ホストページのスクリプトが、先に任意の HTML を送れた）。
//
// 表示は 2 通り。
//  - 一括（VIEWER_RENDER）: 完成した HTML を、1 回で書き込む。
//  - 逐次（VIEWER_STREAM_START → VIEWER_STREAM_CHUNK → VIEWER_STREAM_END）: 文書を開いたまま、完結した単位ごとに
//    追記する（document.write）。開いたままの <main> などの入れ物の中に、後の単位が入るので、一括で解釈したときと
//    同じ構造になる。生成物の <script> も、書き込まれたときに実行される。
//
// どちらも、animate が true なら、図表を描画前の状態にして待つ（見えるのは背景のキャンバスだけ）。
// 親が上から下への塗り替えを終えて VIEWER_PLAY を送ると、描いていく。
//
// 書き込んだ後と、画面の大きさ・配色が変わった後は、文字ごとに、地との比を確かめ、読めない色の文字だけを直す（contrast.ts。#286・#304）。
//
// 生成物（信頼できない）の、ページの移動（ページ由来のデータを URL に載せて外へ出す経路）は、この文書の外で防ぐ:
// 殻のページ（shell.html）の CSP frame-src と、iframe の sandbox 属性（src/shell/index.ts）。
// リンクは、文書の中では移動させず、利用者本人のクリックだけを、親に伝える（guard.ts）。
import { assertNever } from "../shared/guards";
import {
  VIEWER_OPEN_LINK,
  VIEWER_PLAY,
  VIEWER_READY,
  VIEWER_RENDER,
  VIEWER_STREAM_CHUNK,
  VIEWER_STREAM_END,
  VIEWER_STREAM_START,
  type ViewerReadyMessage,
  acceptViewerInit,
  parseViewerMessage,
} from "../shared/messages";
import { fixContrast } from "./contrast";
import { type Drawing, startDrawing } from "./draw";
import { fitScreen } from "./fit";
import { fitDots, installArrowHeads } from "./halftone";
import { type AnchorTarget, clickedAnchor, clickedLinkUrl, isLinkClick, openableUrl } from "./guard";
import { disableWebRtc, filterWrite, guardLinkSinks, resetWrites, setDocumentWritable } from "./hints";
import { equalsAsciiIgnoreCase } from "./primordials";
import { prepareDocument } from "./kit";
import {
  addListener,
  attributeOf,
  baseUriOf,
  debounceOn,
  docClose,
  docOpen,
  docRoot,
  docWrite,
  elementByIdIn,
  eventTargetOf,
  lockStackTraces,
  messageDataOf,
  postToPort,
  preventDefaultOf,
  queryAllOf,
  scrollIntoViewOf,
  scrollToOf,
  watchDarkScheme,
} from "./natives";

// 接続のトークン。親が、iframe の URL のフラグメントに入れた。ホストページは、cross-origin の iframe の URL を読めない。
const token = window.location.hash.slice(1);
let port: MessagePort | null = null;

let drawing: Drawing | null = null;
let streaming = false; // 文書を開いたまま、追記を受けている

// 前の表示の描画が残っていれば、片付ける（タイマーなどを持ち越さない）。
function discardDrawing(): void {
  drawing?.settle();
  drawing = null;
}

// 文書（document）の操作は、すべて、natives.ts の、保持した関数で行う（document.write・document.baseURI などを、
// 直接呼ばない）。生成物が、名前つきの要素（<img name="write"> など）で、覆い隠せるため（DOM Clobbering）。
// ポートとイベント（event.data・event.target・preventDefault・port.postMessage）も、同じ（#37。生成物が、
// プロトタイプを差し替えて、this からポートを奪えたため）。

// 同一文書内の #アンカー リンクで対象要素へスクロールする（空タブを開かず、location も変えない）。
// HTML の仕様（フラグメントへの移動）と同じ順: 空なら先頭 → 元の形の id・name → デコードした形の id・name →
// 「top」（ASCII の大文字・小文字を区別しない）なら先頭。見つからなければ、何もしない（#50）。
function findAnchorElement(name: string): Element | null {
  const byId = elementByIdIn(document, name);
  if (byId) return byId;
  // Array.prototype.find は、生成物が差し替えられるので、添字で走査する（#117）。
  const anchors = queryAllOf(docRoot(document), "a[name]");
  for (let i = 0; i < anchors.length; i += 1) {
    if (attributeOf(anchors[i]!, "name") === name) return anchors[i]!;
  }
  return null;
}

function scrollToAnchor({ raw, decoded }: AnchorTarget): void {
  if (raw === "") {
    scrollToOf(window, 0, 0);
    return;
  }
  const target = findAnchorElement(raw) ?? (decoded === raw ? null : findAnchorElement(decoded));
  if (target) {
    scrollIntoViewOf(target);
    return;
  }
  if (equalsAsciiIgnoreCase(decoded, 0, decoded.length, "top")) scrollToOf(window, 0, 0);
}

// リンクのクリック。生成物の中では、リンクによる移動を、すべて止める（スクリプトが起こした a.click() も）。
// 同一文書内の #アンカー はその場でスクロールし、http・https の絶対 URL だけを親に伝える（親が、新しいタブで開く）。
// isTrusted は、イベントごとの、変更できないプロパティ（[LegacyUnforgeable]）なので、そのまま読んでよい。
//
// リンクだと分かったら、まず preventDefault する（#47）。以降の処理（URL の解釈・アンカーの探索・親への送信）が、
// 失敗しても、止まらなくても、移動は、すでに止まっている。以前は、リンクを URL に解釈できたときだけ止めていて、
// 解釈の途中の例外（差し替えた組み込みが投げる）で、止める前に、処理が終わった。
function onLinkClick(event: MouseEvent): void {
  const target = eventTargetOf(event);
  if (!isLinkClick(target)) return;
  preventDefaultOf(event);
  if (!event.isTrusted) return;
  try {
    const anchor = clickedAnchor(target);
    if (anchor !== null) {
      scrollToAnchor(anchor);
      return;
    }
    const url = clickedLinkUrl(target, baseUriOf(document));
    const openable = url === null ? null : openableUrl(url);
    if (openable !== null && port) postToPort(port, { type: VIEWER_OPEN_LINK, url: openable });
  } catch {
    // 無視する（移動は、すでに止めてある）
  }
}

// 中ボタンのクリック（新しいタブで開く既定の動作）も、リンクなら止める。
function onLinkAuxClick(event: MouseEvent): void {
  if (isLinkClick(eventTargetOf(event))) preventDefaultOf(event);
}

// 1 画面の図解（#80）を、画面に収め（fit.ts）、図の網点の間隔を、決まった大きさに合わせる（halftone.ts。#206）。
// 書き込み・追記のたびと、読み込み後・画面の大きさが変わったときに呼ぶ。
// 描画前の状態（draw.ts）は、透明度と切り抜きだけで、大きさを変えないので、描画の前後で、配置は変わらない。
function fitToScreen(): void {
  try {
    fitScreen(document);
    fitDots(document);
  } catch {
    // 無視する（縮められなくても・点の間隔がそろわなくても、図解はそのまま見える）
  }
}

// 生成物が指示に反して書いた、地に溶ける色の文字を、読める色に直す（contrast.ts。#286）。
// 配色（ライト/ダーク）が切り替わったときも、確かめ直す。監視は、生成物が書き込まれる前に、始める。
const isDark = watchDarkScheme(window, () => fixColors());
function fixColors(): void {
  try {
    fixContrast(document, isDark());
  } catch {
    // 無視する（直せなくても、図解はそのまま見える）
  }
}

// 画面の幅で色が変わる図解（@media）に備えて、大きさが変わった後も、文字の色を確かめ直す（#304）。
// 収まり（fitToScreen）は、これまでどおり、その場で合わせる。文字の色は、すべての文字の計算済みのスタイルを読むので、
// 続けて変わっている間は待ち、止まってから 1 回にまとめる。
const RESIZE_SETTLE_MS = 150;
const fixColorsSoon = debounceOn(window, fixColors, RESIZE_SETTLE_MS);
function onResize(): void {
  fitToScreen();
  drawing?.recheck(); // 収めた後の大きさで、描画待ちの図表を確かめ直す（#324）
  fixColorsSoon();
}

// 書き込み・追記の後と、読み込みの後に、そろえて行う調整。
function adjustDocument(): void {
  fitToScreen();
  fixColors();
}

// 画像の寸法や生成物の load 処理による、高さや色の変化を、次の描画前にまとめて反映する（#258・#286）。
const requestFrame = window.requestAnimationFrame.bind(window);
let adjustPending = false;
function adjustAfterLoad(): void {
  if (adjustPending) return;
  adjustPending = true;
  requestFrame(() => {
    adjustPending = false;
    adjustDocument();
  });
}

// 文書を開いて、書き始める。先頭に、固定の前置き（kit.ts。doctype・<head>・DNS の先読みを止める meta・部品集）を付ける。
// <link> の取り除き（filterWrite）は、前置きを付けた後の、書き込む直前の文字列にかける。前の表示の生成物が、
// String.prototype を差し替えていると、前置きを付ける処理（文字列の加工）の結果に、<link> を混ぜられるため。
// document.open() は、文書のイベントリスナーを消す。書き込む前に、リンクのリスナーを付け直す
// （生成物のスクリプトより、先に登録されるので、生成物は、これを外せない）。
// リスナーは、document ではなく window の capture に付ける（#47）。window の capture のリスナーは、イベントの経路の
// いちばん先頭で動くので、生成物が、window や document の capture のリスナーで stopPropagation() しても、先に動く。
// 生成物自身は、document.open()（使えなくしてある。hints.ts）でも、リスナーを消せない。
function openDocument(html: string): void {
  resetWrites(); // <link> の取り除き（書き込みをまたぐ分）を、最初から（hints.ts）
  docOpen(document);
  addListener(window, "click", onLinkClick as EventListener, true);
  addListener(window, "auxclick", onLinkAuxClick as EventListener, true);
  addListener(window, "resize", onResize);
  addListener(window, "load", adjustAfterLoad);
  addListener(document, "load", adjustAfterLoad, true); // 画像の load は window に届かない
  writeDocument(prepareDocument(html));
  try {
    installArrowHeads(document);
  } catch {
    // 無視する（矢じりがなくても、図解はそのまま見える）
  }
  adjustDocument();
}

// 生成物の同期的な追記だけを許可し、次のチャンクを待つ間や例外時には許可を残さない（#209）。
function writeDocument(html: string): void {
  const filtered = filterWrite(html);
  setDocumentWritable(true);
  try {
    docWrite(document, filtered);
  } finally {
    setDocumentWritable(false);
  }
}

function onPortMessage(event: MessageEvent): void {
  const message = parseViewerMessage(messageDataOf(event));
  if (!message) return;

  switch (message.type) {
    case VIEWER_PLAY:
      drawing?.play();
      return;

    // 追記は、書きかけの文書があるときだけ。
    case VIEWER_STREAM_CHUNK:
      if (!streaming) return;
      writeDocument(message.html);
      adjustDocument();
      drawing?.extend();
      return;
    case VIEWER_STREAM_END:
      if (!streaming) return;
      streaming = false;
      writeDocument(message.html);
      docClose(document);
      adjustDocument();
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
        docClose(document);
        fitToScreen();
        if (message.animate) drawing = startDrawing(document);
      }
      return;
    }
    default:
      assertNever(message, "viewer が受け取るメッセージ");
  }
}

// 接続の合図。親（window.parent）から、トークンが一致し、ポートが添えられているときだけ、1 回だけ受け付ける。
// ホストページの window.frames には、この viewer は現れない（closed の Shadow DOM の中）。ただし、生成物が
// top.postMessage すると、event.source で参照を得られる（#113）。それを使って送っても、送信元が親ではないので、無視される。
function onInit(event: MessageEvent): void {
  if (port !== null) return;
  const received = acceptViewerInit(event, { token, source: window.parent });
  if (!received) return;

  port = received;
  port.onmessage = onPortMessage;
  window.removeEventListener("message", onInit);
  // トークンは、使い終わった。リスナーを外し、port も決まったので、読まれても、接続のやり直しには使えない。
  // 念のため、URL からも消す。sandbox の不透明なオリジンで、ブラウザに拒否されても（SecurityError）、守りも接続も変わらない（#265）。
  try {
    window.history.replaceState(null, "", window.location.href.split("#")[0]);
  } catch {
    // 無視する（上のとおり、残っていても使えない）
  }
  postToPort(port, { type: VIEWER_READY } satisfies ViewerReadyMessage);
}

// 生成物が書き込まれる前に、リソースヒント・WebRTC による、外への通信の備えを入れる（hints.ts）。
// スタックの API も、使わせない（natives.ts。呼び出し中の this・関数から、ポートを辿れたため。#37）。
guardLinkSinks(window);
disableWebRtc(window);
lockStackTraces(window);

window.addEventListener("message", onInit);
