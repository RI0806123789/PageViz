// 殻のページ（shell.html）のスクリプト。ページに重ねる iframe は、viewer.html ではなく、これを読み込む。
// AI が生成した HTML/JS を表示する viewer.html は、この殻の「子フレーム」として開く。
//
// なぜ、殻を挟むのか: 生成物のスクリプトは、location = "https://…?d=ページ由来のデータ" のように、
// 自分自身を別の URL へ移動させて、データを外へ出せる。CSP の default-src 'none' は、ページの移動を制限しない。
// iframe の移動は、**埋め込んでいる側の文書**の CSP（frame-src）で検査される。viewer.html を、ホストページ
// （CSP を決められない）の直接の子にせず、CSP を自分で決められる殻の子にすれば、殻の `frame-src 'self'` が、
// viewer.html の http(s) への移動を、ブラウザの側で拒否する（e2e/security.mjs の B が、実 Chromium で確かめる）。
// 子フレームの sandbox 属性（allow-scripts だけ）は、親（殻）への移動・ポップアップ・フォーム・トップへの移動を許さない。
//
// 接続の手順は shared/messages.ts。殻は、ホストの合図（VIEWER_INIT）の、トークンを確かめ、子フレームの準備ができたら、
// 受け取ったポートを、そのまま子フレームに渡す。以後、殻は何もしない（やりとりは、親 ⇔ 子フレームの、ポートの上）。
import { VIEWER_INIT, type ViewerInitMessage, parseViewerInit } from "../shared/messages";

// 親が、iframe の URL のフラグメントに入れたトークン。子フレームにも、同じ値を渡す。
// iframe を作った者（親）が決める値なので、サイトが自分で殻を埋め込めば、サイトはトークンを知っている（#85）。
// 防げるのは、iframe を作っていない者（コンテンツスクリプトが作った iframe に対する、ホストページ）の割り込みだけ。
const token = window.location.hash.slice(1);
let connected = false;

function onInit(event: MessageEvent): void {
  if (connected || event.source !== window.parent) return;
  const init = parseViewerInit(event.data);
  const [port] = event.ports;
  if (!init || !port || token === "" || init.token !== token) return;
  connected = true;
  window.removeEventListener("message", onInit);

  const child = document.createElement("iframe");
  child.setAttribute("sandbox", "allow-scripts");
  child.referrerPolicy = "no-referrer";
  child.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0;background:transparent";
  // 子フレームの読み込みが終わってから、合図とポートを渡す（子フレームの viewer/index.ts が、待っている）。
  child.addEventListener(
    "load",
    () => {
      const forward: ViewerInitMessage = { type: VIEWER_INIT, token };
      child.contentWindow?.postMessage(forward, "*", [port]);
    },
    { once: true },
  );
  child.src = `viewer.html#${token}`;
  document.body.append(child);
}

window.addEventListener("message", onInit);
