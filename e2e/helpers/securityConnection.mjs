// e2e/security.mjs の A: viewer への割り込み（#4・#5・#113）。
//
// オーバーレイの iframe は、closed の Shadow DOM の中にあり、ホストページの window.frames には、現れない（window.frames は、
// shadow tree の中の iframe を数えない。実 Chromium 159）。以前は「数える」前提で、window.frames の全部へ偽の合図を
// 連打していて、連打は 1 回も実行されず、URL の読み取りは undefined の TypeError で、どちらも空振りのまま合格していた（#113）。
// そこで、2 つに分けて確かめる。
//   A1. 実際のオーバーレイ: ホストページの window.frames からは届かない。接続の済んだ viewer は、親（殻）が、正しいトークンで
//       送り直しても、受け付けない。
//   A2. 合図の検証そのもの: shell.html・viewer.html を、ページが自分で埋め込み（web_accessible_resources。#85）、接続の前に、
//       違う送信元・違うトークンの合図を送る。最後に、正しい合図で接続できることを確かめる（対照）。
// どちらも、送った合図が相手の window に届いたことを、相手のフレームで記録して確かめる（届かなければ、無視されたことに
// ならない）。
import { loadTsModule } from "../../scripts/loadTs.mjs";
import { mockGemini, sleep } from "./shared.mjs";

const { VIEWER_INIT, VIEWER_READY, VIEWER_RENDER } = await loadTsModule("src/shared/messages.ts");

const PWNED_HTML = "<h1 id='pwned'>PWNED</h1>";

// フレームの window に届いた message を記録する（拡張機能のリスナーとは別に、後から足すだけ）。
const recordMessages = (frame) =>
  frame.evaluate(() => {
    window.__arrived = [];
    window.addEventListener("message", (e) => window.__arrived.push({ type: e.data?.type, token: e.data?.token, fromParent: e.source === window.parent }));
  });
const arrivedIn = (frame) => frame.evaluate(() => window.__arrived);
const rendered = (frame) => frame.evaluate(() => ({ real: !!document.getElementById("real"), pwned: !!document.getElementById("pwned") }));

export async function runConnectionChecks(env) {
  await checkOverlay(env);
  for (const file of ["shell.html", "viewer.html"]) await checkHandshake(env, file);
}

// ---------- A1. 実際のオーバーレイ ----------
async function checkOverlay({ sw, check, send, viewerOf, open, restore }) {
  await mockGemini(sw, `<!doctype html><html><head><title>t</title></head><body><h1 id="real">本物の結果</h1></body></html>`);
  const { page, tabId } = await open();
  await page.evaluate(() => {
    window.__seen = []; // window に届いた message
    window.addEventListener("message", (e) => window.__seen.push(e.data && e.data.type));
  });

  const started = await send({ type: "START", tabId });
  check("A: START は done になる", started.status === "done", JSON.stringify(started));
  await sleep(600);
  const viewer = await viewerOf(page);
  check("A: viewer フレームが存在する", !!viewer);
  if (viewer) {
    const shell = viewer.parentFrame();
    check("A: 本物の結果が表示される", (await rendered(viewer)).real);
    // viewer は、殻（shell.html）の子フレーム。親（殻）の CSP が、viewer の移動を検査する。
    check("A: viewer は、殻の子フレームとして開かれている", /^chrome-extension:\/\/[^/]+\/shell\.html/.test(shell?.url() ?? ""), shell?.url().split("#")[0]);

    const host = await page.evaluate(() => {
      const control = document.createElement("iframe"); // 対照: Light DOM の iframe は、window.frames に数えられる
      document.body.append(control);
      const counted = window.frames.length;
      control.remove();
      const root = document.getElementById("pageviz-root");
      return { counted, frames: window.frames.length, closed: !!root && root.shadowRoot === null };
    });
    check("A: ホストページの window.frames に、オーバーレイの iframe は現れない（対照: Light DOM の iframe は数えられる）", host.counted === 1 && host.frames === 0, JSON.stringify(host));
    check("A: ホストページは、オーバーレイの Shadow DOM（iframe の URL・トークン）を読めない", host.closed, JSON.stringify(host));

    // 接続の済んだ viewer へ、本当の親（殻）から、本当のトークンで、合図と描画の依頼を送る。
    // 描画した後の viewer は、二重に守られている（リスナーを自分で外すことと、document.open() が window のリスナーを
    // 消すこと）。片方を外しただけでは、ここは失敗しない。「1 回だけ受け付ける」判定の削除は、A2 の viewer.html が見つける。
    await recordMessages(viewer);
    const answered = await shell.evaluate(
      async ({ VIEWER_INIT, VIEWER_RENDER, html }) => {
        const got = [];
        const channel = new MessageChannel();
        channel.port1.onmessage = (e) => got.push(e.data?.type);
        const child = document.querySelector("iframe").contentWindow;
        child.postMessage({ type: VIEWER_INIT, token: window.location.hash.slice(1) }, "*", [channel.port2]);
        child.postMessage({ type: VIEWER_RENDER, html, animate: false }, "*");
        await new Promise((resolve) => setTimeout(resolve, 500));
        return got;
      },
      { VIEWER_INIT, VIEWER_RENDER, html: PWNED_HTML },
    );
    const arrived = await arrivedIn(viewer);
    check("A: 送り直した合図と描画の依頼は、viewer の window に届いている", arrived.length === 2 && arrived.every((m) => m.fromParent) && arrived[0].type === VIEWER_INIT && arrived[1].type === VIEWER_RENDER, JSON.stringify(arrived.map(({ type, fromParent }) => ({ type, fromParent }))));
    check("A: 接続の済んだ viewer は、2 回目の合図を受け付けない（ポートを差し替えない）", answered.length === 0, JSON.stringify(answered));
    const after = await rendered(viewer);
    check("A: 接続の済んだ viewer は、window に届いた描画の依頼を、表示しない", after.real && !after.pwned, JSON.stringify(after));
  }
  const seen = await page.evaluate(() => window.__seen);
  check("A: ホストページの window に、viewer からの準備完了（VIEWER_READY）が届かない", !seen.includes(VIEWER_READY), JSON.stringify(seen));
  await restore(page, tabId);
  await page.close();
}

// ---------- A2. 接続の合図の検証 ----------
async function checkHandshake({ id, check, open }, file) {
  const token = "a".repeat(32);
  const wrongToken = "0".repeat(32);
  const { page } = await open();
  await page.evaluate(async (src) => {
    const frame = document.createElement("iframe");
    frame.id = "pv-probe";
    frame.setAttribute("sandbox", "allow-scripts");
    frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0";
    const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
    frame.src = src;
    document.body.append(frame);
    await loaded;
  }, `chrome-extension://${id}/${file}#${token}`);
  const target = await (await page.$("#pv-probe")).contentFrame();
  await recordMessages(target);

  const outcome = await page.evaluate(
    async ({ VIEWER_INIT, VIEWER_RENDER, VIEWER_READY, token, wrongToken, html, sendRender }) => {
      const frame = document.getElementById("pv-probe");
      // 別の送信元: このページの中の、別の iframe の window から送る（相手の親ではない）。
      const helper = document.createElement("iframe");
      document.body.append(helper);
      const fromHelper = new helper.contentWindow.Function("target", "message", "port", "target.postMessage(message, '*', [port])");
      const direct = (to, message, port) => to.postMessage(message, "*", [port]);

      const got = {};
      const attempt = (name, value, post) => {
        const channel = new MessageChannel();
        got[name] = [];
        channel.port1.onmessage = (e) => got[name].push(e.data?.type);
        post(frame.contentWindow, { type: VIEWER_INIT, token: value }, channel.port2);
        return channel.port1;
      };
      const wait = async (done) => {
        for (let i = 0; i < 100 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
      };

      attempt("wrongSource", token, fromHelper);
      attempt("wrongToken", wrongToken, direct);
      // 接続の前の、window への描画の依頼（殻には、まだ viewer がないので、viewer.html を直接開いたときだけ送る）。
      if (sendRender) frame.contentWindow.postMessage({ type: VIEWER_RENDER, html, animate: false }, "*");
      window.__pvPort = attempt("right", token, direct);
      await wait(() => got.right.includes(VIEWER_READY));
      attempt("again", token, direct);
      await new Promise((resolve) => setTimeout(resolve, 500));

      let location;
      try {
        location = `読めた: ${frame.contentWindow.location.href}`;
      } catch (e) {
        location = e.name;
      }
      helper.remove();
      return { got, location };
    },
    { VIEWER_INIT, VIEWER_RENDER, VIEWER_READY, token, wrongToken, html: PWNED_HTML, sendRender: file === "viewer.html" },
  );

  const inits = (await arrivedIn(target)).filter((m) => m.type === VIEWER_INIT);
  const shape = inits.map((m) => `${m.fromParent ? "親" : "別の送信元"}・${m.token === token ? "正" : "誤"}`);
  check(`A: ${file} に、合図が 4 通りとも届いている`, shape.join(",") === "別の送信元・正,親・誤,親・正,親・正", JSON.stringify(shape));
  const detail = JSON.stringify(outcome.got);
  check(`A: ${file} は、親ではない送信元の合図を、受け付けない`, outcome.got.wrongSource.length === 0, detail);
  check(`A: ${file} は、トークンが違う合図を、受け付けない`, outcome.got.wrongToken.length === 0, detail);
  check(`A: ${file} は、正しい合図で接続できる（対照）`, outcome.got.right.includes(VIEWER_READY), detail);
  check(`A: ${file} は、接続の後の 2 回目の合図を、受け付けない`, outcome.got.again.length === 0, detail);
  check(`A: ホストページは、${file} の URL（トークン入り）を読めない`, outcome.location === "SecurityError", outcome.location);

  // 表示するフレーム。殻なら、その子の viewer（接続できなければ、存在しない）。
  const viewer = file === "viewer.html" ? target : target.childFrames()[0];
  if (viewer) {
    const before = await rendered(viewer);
    if (file === "viewer.html") check("A: viewer.html は、接続の前に window に届いた描画の依頼を、表示しない", !before.pwned, JSON.stringify(before));
    await page.evaluate((message) => window.__pvPort.postMessage(message), { type: VIEWER_RENDER, html: "<h1 id='real'>本物</h1>", animate: false });
    const shown = await viewer.waitForFunction(() => !!document.getElementById("real"), null, { timeout: 5000 }).then(() => true, () => false);
    check(`A: ${file} は、接続したポートに届いた描画の依頼は、表示する（対照）`, shown);
  } else {
    check(`A: ${file} の中に、viewer が開く`, false);
  }
  await page.close();
}
