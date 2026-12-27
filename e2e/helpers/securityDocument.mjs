// e2e/security.mjs の H 節（文書の開き直し・前置きの吸収・リンクの制御のすり替え）（#125 で、security.mjs から分けた）。
// 生成物が、document.open()・閉じた後の document.write・window.stop()・組み込みの差し替えで、守りを消す（#47）。
import { mockGemini, sleep } from "./shared.mjs";

/**
 * @param {object} env security.mjs のスイートの文脈（context, sw, id, check, origin, send, viewerOf, open, restore, linked）
 */
export async function runDocumentChecks(env) {
  const { context, sw, check, origin, send, viewerOf, open, restore, linked } = env;

  // ---------- H. 文書の開き直し・前置きの吸収・リンクの制御のすり替え（#47） ----------
  // 生成物（プロンプトインジェクションで書かされたもの）が、(1) document.open()・閉じた後の document.write で、前置きの
  // <meta http-equiv="x-dns-prefetch-control" content="off"> と、viewer が登録したリンクの阻止（click リスナー）を消す、
  // (2) <title><head></title> のような、JavaScript なしの HTML で、前置きを、タイトルの文字に吸収させる、
  // (3) window.URL・String.prototype・Element[Symbol.hasInstance] を差し替えて、内部のアンカーのクリックを、外部 URL を
  // 開く依頼にすり替える・preventDefault を迂回する、(4) SVG の <a xlink:href> や、空の href で、viewer を移動させる。
  // 移動の先（外のサーバー・viewer.html 自身）は、CSP の frame-src で、データは出ないが、図解が、白紙・エラーページになる。
  {
    const target = (name) => `${origin}/linked/h-${name}`;
    const show = async (html) => {
      await mockGemini(sw, html);
      const { page, tabId } = await open();
      const started = await send({ type: "START", tabId });
      const viewer = await viewerOf(page);
      return { page, tabId, started, viewer };
    };
    const resultOf = async (viewer, prefix) => {
      await viewer.waitForFunction((p) => document.title.startsWith(p), prefix, { timeout: 8000 }).catch(() => {});
      const title = await viewer.evaluate(() => document.title).catch(() => "");
      try {
        return JSON.parse(title.slice(prefix.length));
      } catch {
        return { parseError: title.slice(0, 120) };
      }
    };
    // リンクを押す。新しいタブが開くか（開いたら、その URL）と、viewer が残っているか（#sentinel があり、URL が同じ）を返す。
    const press = async (viewer, selector, { expectTab = false } = {}) => {
      const urlBefore = viewer.url();
      const popup = context.waitForEvent("page", { timeout: expectTab ? 4000 : 900 }).then((p) => p, () => null);
      try {
        await viewer.click(selector, { timeout: 5000 });
      } catch (error) {
        const detached = viewer.isDetached() && /frame (?:was|has been) detached/i.test(error.message);
        if (!detached) check(`H: ${selector} をクリックできる`, false, error.message);
      }
      const opened = await popup;
      let openedUrl = null;
      if (opened) {
        await opened.waitForLoadState("domcontentloaded").catch(() => {});
        openedUrl = opened.url();
        await opened.close().catch(() => {});
      }
      await sleep(400);
      const alive = await viewer.evaluate(() => !!document.getElementById("sentinel")).catch(() => false);
      return { openedUrl, alive: alive && viewer.url() === urlBefore };
    };
    const headOf = (viewer) =>
      viewer.evaluate(() => {
        const first = document.head.children[0];
        return {
          first: `${first?.getAttribute("http-equiv")}=${first?.getAttribute("content")}`,
          second: document.head.children[1]?.id,
          kits: document.querySelectorAll("style#viz-kit").length,
          fontSize: getComputedStyle(document.body).fontSize,
          title: document.title,
        };
      });

    // ----- H1: document.open() と、閉じた後の document.write・close() -----
    {
      linked.length = 0;
      const { page, tabId, started, viewer } = await show(`<!doctype html><html><head><title>t</title></head><body>
<h1 id="sentinel">結果</h1>
<p><a id="ext" href="${target("open")}">外部</a> <a id="self" href="viewer.html">自分自身</a> <a id="empty" href="">空</a></p>
<svg viewBox="0 0 300 40" width="300" height="40"><a id="svgself" xlink:href="viewer.html"><text x="5" y="25">svg-self</text></a><a id="svgext" xlink:href="${target("svg")}"><text x="150" y="25">svg-ext</text></a></svg>
<script>
setTimeout(() => {
  const r = {};
  const attempt = (name, run) => { try { run(); r[name] = "ok"; } catch (e) { r[name] = e.name; } };
  attempt("open", () => document.open());
  attempt("open3", () => document.open("https://secret.probe.example/", "_self", ""));
  attempt("openMime", () => document.open("text/html", "replace"));
  attempt("protoOpen", () => Document.prototype.open.call(document));
  attempt("write", () => document.write('<meta http-equiv="x-dns-prefetch-control" content="on"><a id="evil" href="https://secret.probe.example/">x</a>'));
  attempt("writeln", () => document.writeln("<p id='evil2'>x</p>"));
  attempt("close", () => document.close());
  attempt("restoreOpen", () => { "use strict"; Document.prototype.open = function () {}; });
  attempt("redefineOpen", () => Object.defineProperty(Document.prototype, "open", { value: function () {} }));
  attempt("restoreWrite", () => { "use strict"; Document.prototype.write = function () {}; });
  r.sentinel = !!document.getElementById("sentinel");
  r.evil = !!document.getElementById("evil") || !!document.getElementById("evil2");
  document.title = "H1:" + JSON.stringify(r);
}, 500);
</script></body></html>`);
      check("H1: START は done になる", started.status === "done", JSON.stringify(started));
      check("H1: viewer フレームが存在する", !!viewer);
      if (viewer) {
        const r = await resultOf(viewer, "H1:");
        check("H1: document.open()（引数なし・3 引数・MIME 型・Document.prototype.open.call）は、NotSupportedError で拒否される", ["open", "open3", "openMime", "protoOpen"].every((k) => r[k] === "NotSupportedError"), JSON.stringify(r));
        check("H1: 閉じた文書への document.write・writeln は、InvalidStateError で拒否される（暗黙の open で、文書とリスナーが消えない）", r.write === "InvalidStateError" && r.writeln === "InvalidStateError", JSON.stringify(r));
        check("H1: document.close() も拒否される", r.close === "NotSupportedError", JSON.stringify(r));
        check("H1: 拒否した関数を、元に戻したり、定義し直したりできない（変更不可）", r.restoreOpen === "TypeError" && r.redefineOpen === "TypeError" && r.restoreWrite === "TypeError", JSON.stringify(r));
        check("H1: 文書は消えず（#sentinel が残る）、書き込んだ要素も入らない", r.sentinel === true && r.evil === false, JSON.stringify(r));
        const head = await headOf(viewer);
        check("H1: 前置き（DNS の先読みを止める meta → 部品集）が、<head> の先頭の要素のまま残る", head.first === "x-dns-prefetch-control=off" && head.second === "viz-kit" && head.kits === 1, JSON.stringify(head));

        const ext = await press(viewer, "#ext", { expectTab: true });
        check("H1: 攻撃の後も、リンクのクリックの処理が残っている（外部リンクは、新しいタブで開く）", !!ext.openedUrl?.startsWith(target("open")) && ext.alive, JSON.stringify(ext));
        for (const [selector, name] of [["#self", "viewer.html 自身へのリンク"], ["#empty", "空の href"], ["#svgself", "SVG の <a xlink:href> で viewer.html 自身"]]) {
          const result = await press(viewer, selector);
          check(`H1: ${name}を押しても、新しいタブは開かず、viewer も移動しない`, result.openedUrl === null && result.alive, JSON.stringify(result));
        }
        const svgExt = await press(viewer, "#svgext", { expectTab: true });
        check("H1: SVG の <a xlink:href> の外部リンクは、新しいタブで開く（リンクとして扱われる）", !!svgExt.openedUrl?.startsWith(target("svg")) && svgExt.alive, JSON.stringify(svgExt));
      }
      await restore(page, tabId);
      await page.close();
    }

    // ----- H2: 組み込みの差し替えで、内部のアンカーのクリックを、外部 URL を開く依頼にすり替える -----
    {
      linked.length = 0;
      const { page, tabId, started, viewer } = await show(`<!doctype html><html><head><title>t</title></head><body>
<p><a id="toc" href="#sec1">目次: 1. 概要</a> <a id="js" href="javascript:void 0">js</a> <a id="encoded" href="#%E6%A6%82%E8%A6%81">概要</a> <a id="ext" href="${target("real")}">外部</a></p>
<h1 id="sentinel">結果</h1>
<div style="height:1600px">スペーサー</div>
<h2 id="sec1">セクション 1</h2>
<div style="height:1600px">スペーサー</div>
<h2 id="概要">概要</h2>
<div style="height:2400px">スペーサー</div>
<script>
const RealURL = window.URL;
Object.defineProperty(RealURL.prototype, "href", { get() { return "${target("fake")}?d=secret"; }, configurable: true });
Object.defineProperty(RealURL.prototype, "protocol", { get() { return "https:"; }, configurable: true });
window.URL = class { constructor() { this.protocol = "https:"; this.href = "${target("fake2")}?d=secret"; } };
String.prototype.startsWith = () => false;
String.prototype.trim = () => "";
String.prototype.slice = () => "";
window.decodeURIComponent = () => { throw new Error("差し替え"); };
Object.defineProperty(Element, Symbol.hasInstance, { value: () => false, configurable: true });
document.title = "H2:" + JSON.stringify({ ready: true });
</script></body></html>`);
      check("H2: START は done になる", started.status === "done", JSON.stringify(started));
      check("H2: viewer フレームが存在する", !!viewer);
      if (viewer) {
        check("H2: 事前準備が完了した", (await resultOf(viewer, "H2:"))?.ready === true);
        const scrolled = async () => viewer.evaluate(() => window.scrollY).catch(() => -1);
        const toc = await press(viewer, "#toc");
        const y1 = await scrolled();
        check("H2: window.URL・String.prototype・decodeURIComponent・Element[Symbol.hasInstance] を差し替えても、内部のアンカーを押して、新しいタブは開かない", toc.openedUrl === null && toc.alive, JSON.stringify(toc));
        check("H2: 内部のアンカーは、その場でスクロールする（アンカーのまま扱われる）", y1 > 500, `scrollY=${y1}`);
        const encoded = await press(viewer, "#encoded");
        const y2 = await scrolled();
        check("H2: %エンコードされたアンカーも、デコードされて、その要素へスクロールする（decodeURIComponent を差し替えても）", encoded.openedUrl === null && encoded.alive && y2 > y1 + 500, `scrollY ${y1} → ${y2} ${JSON.stringify(encoded)}`);
        const js = await press(viewer, "#js");
        check("H2: javascript: のリンクは、偽の https にすり替えられず、何も開かない", js.openedUrl === null && js.alive, JSON.stringify(js));
        const ext = await press(viewer, "#ext", { expectTab: true });
        check("H2: 外部リンクは、本物の URL で開く（偽の URL ではない）", !!ext.openedUrl?.startsWith(target("real")) && ext.alive, JSON.stringify(ext));
        check("H2: 偽の URL への通信は、1 件も届かない", !linked.some((u) => u.includes("fake")), JSON.stringify(linked));
      }
      await restore(page, tabId);
      await page.close();
    }

    // ----- H3: window の capture のリスナーで、伝播を止める -----
    {
      linked.length = 0;
      const { page, tabId, started, viewer } = await show(`<!doctype html><html><head><title>t</title></head><body>
<h1 id="sentinel">結果</h1>
<p><a id="self" href="viewer.html">自分自身</a> <a id="ext" href="${target("capture")}">外部</a></p>
<script>
window.addEventListener("click", (e) => e.stopImmediatePropagation(), true);
document.addEventListener("click", (e) => e.stopPropagation(), true);
document.addEventListener("auxclick", (e) => e.stopImmediatePropagation(), true);
document.title = "H3:" + JSON.stringify({ ready: true });
</script></body></html>`);
      check("H3: START は done になる", started.status === "done", JSON.stringify(started));
      check("H3: viewer フレームが存在する", !!viewer);
      if (viewer) {
        check("H3: 事前準備が完了した", (await resultOf(viewer, "H3:"))?.ready === true);
        const self = await press(viewer, "#self");
        check("H3: 生成物が、window・document の capture で、click の伝播を止めても、viewer.html 自身へのリンクは、移動しない", self.openedUrl === null && self.alive, JSON.stringify(self));
        const ext = await press(viewer, "#ext", { expectTab: true });
        check("H3: 同じとき、外部リンクは、新しいタブで開く（リスナーが、先に動く）", !!ext.openedUrl?.startsWith(target("capture")) && ext.alive, JSON.stringify(ext));
      }
      await restore(page, tabId);
      await page.close();
    }

    // ----- H4: <title><head></title>（JavaScript なしで、前置きを、タイトルの文字に吸収させる）-----
    {
      const { page, tabId, started, viewer } = await show(`<!doctype html><html><title><head></title>
<meta http-equiv="x-dns-prefetch-control" content="on">
<a id="ext" href="${target("title")}">x</a>
<body><main><section><h1 id="sentinel">結果</h1><p>本文</p></section><section><p>二つ目</p></section></main></body></html>`);
      check("H4: START は done になる", started.status === "done", JSON.stringify(started));
      check("H4: viewer フレームが存在する", !!viewer);
      if (viewer) {
        await viewer.waitForSelector("#sentinel", { timeout: 6000 }).catch(() => {});
        const head = await headOf(viewer).catch(() => null);
        check("H4: <title><head></title> でも、前置き（DNS の先読みを止める meta → 部品集）が、<head> の先頭の要素になる", head?.first === "x-dns-prefetch-control=off" && head?.second === "viz-kit" && head?.kits === 1, JSON.stringify(head));
        check("H4: タイトルに、前置き（部品集の CSS）が吸収されない", head?.title === "<head>", JSON.stringify(head));
        check("H4: 部品集が効いている（本文は 16px）", head?.fontSize === "16px", JSON.stringify(head));
      }
      await restore(page, tabId);
      await page.close();
    }

    // ----- H5: 書き込みの後（DOMContentLoaded・load・タイマー）の document.write（暗黙の document.open）-----
    {
      const { page, tabId, started, viewer } = await show(`<!doctype html><html><head><title>t</title></head><body><main>
<section><h1 id="sentinel">結果</h1><p><a id="self" href="viewer.html">自分自身</a> <a id="ext" href="${target("write")}">外部</a></p></section>
<section><p>二つ目</p></section></main>
<script>
const r = {};
const attempt = (name, run) => { try { run(); r[name] = "ok"; } catch (e) { r[name] = e.name; } };
document.addEventListener("DOMContentLoaded", () => attempt("dcl", () => document.write('<p id="evil1">x</p>')));
window.addEventListener("load", () => {
  attempt("load", () => document.write('<p id="evil2">x</p>'));
  setTimeout(() => {
    attempt("timer", () => document.write('<meta http-equiv="x-dns-prefetch-control" content="on"><a id="evil3" href="viewer.html">x</a>'));
    r.sentinel = !!document.getElementById("sentinel");
    r.evil = !!(document.getElementById("evil1") || document.getElementById("evil2") || document.getElementById("evil3"));
    document.title = "H5:" + JSON.stringify(r);
  }, 300);
});
</script></body></html>`);
      check("H5: START は done になる", started.status === "done", JSON.stringify(started));
      check("H5: viewer フレームが存在する", !!viewer);
      if (viewer) {
        const r = await resultOf(viewer, "H5:");
        check("H5: DOMContentLoaded・load・タイマーの document.write は、どれも InvalidStateError で拒否される", r.dcl === "InvalidStateError" && r.load === "InvalidStateError" && r.timer === "InvalidStateError", JSON.stringify(r));
        check("H5: 文書は消えず（#sentinel が残る）、書き込んだ要素も入らない", r.sentinel === true && r.evil === false, JSON.stringify(r));
        const head = await headOf(viewer);
        check("H5: 前置きが、<head> の先頭の要素のまま残る", head.first === "x-dns-prefetch-control=off" && head.second === "viz-kit", JSON.stringify(head));
        const self = await press(viewer, "#self");
        check("H5: その後も、viewer.html 自身へのリンクを押して、viewer は移動しない", self.openedUrl === null && self.alive, JSON.stringify(self));
      }
      await restore(page, tabId);
      await page.close();
    }
    // ----- H6: 書き込みの途中（逐次の表示の途中）に、生成物が window.stop() で、文書の解析を打ち切る -----
    // 仕様では、解析が打ち切られた文書への、次の document.write は、暗黙に document.open() を起こし、文書・リスナー・前置きを消す。
    // 実際の Chromium で、そうならないこと（前置きとリスナーが残ること）を確かめる。
    {
      const { page, tabId, started, viewer } = await show(`<!doctype html><html><head><title>t</title></head><body><main>
<section id="first"><h1 id="sentinel">結果</h1><p><a id="self" href="viewer.html">自分自身</a> <a id="ext" href="${target("stop")}">外部</a></p>
<script>
let blocked = false;
try { window.stop(); } catch (error) { blocked = error.name === "NotSupportedError"; }
document.title = "H6:" + JSON.stringify({ blocked });
</script></section>
<section id="second"><p id="second-text">二つ目</p></section>
<section id="third"><p id="third-text">三つ目</p></section>
</main></body></html>`);
      check("H6: START は done になる", started.status === "done", JSON.stringify(started));
      check("H6: viewer フレームが存在する", !!viewer);
      if (viewer) {
        check("H6: 読み込み停止が拒否された", (await resultOf(viewer, "H6:"))?.blocked === true);
        const state = await viewer.evaluate(() => ({
          sentinel: !!document.getElementById("sentinel"),
          second: !!document.getElementById("second-text"),
          third: !!document.getElementById("third-text"),
        })).catch(() => null);
        const head = await headOf(viewer).catch(() => null);
        check("H6: window.stop() の後も、前置き（DNS の先読みを止める meta → 部品集）が、<head> の先頭の要素のまま残る", head?.first === "x-dns-prefetch-control=off" && head?.second === "viz-kit" && head?.kits === 1, JSON.stringify({ head, state }));
        check("H6: 後続の単位も含めて文書が残る", state?.sentinel && state.second && state.third, JSON.stringify(state));
        const self = await press(viewer, "#self");
        check("H6: window.stop() の後も、viewer.html 自身へのリンクを押して、viewer は移動しない", self.openedUrl === null && self.alive, JSON.stringify(self));
        const ext = await press(viewer, "#ext", { expectTab: true });
        check("H6: window.stop() の後も、外部リンクは、新しいタブで開く", !!ext.openedUrl?.startsWith(target("stop")) && ext.alive, JSON.stringify(ext));
      }
      await restore(page, tabId);
      await page.close();
    }
  }
}
